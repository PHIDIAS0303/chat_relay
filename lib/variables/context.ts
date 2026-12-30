import {validName} from "../pluginSettings.js";
import {clocks} from "./clocks.js";
import {server, slot} from "./server.js";
import type {
	FieldInfo, Fields, Frame, RenderContext, RenderInput, Resolved, TemplateVariable, VariableResolver,
} from "./types.js";

/** Copy the adapter's data, never the provider's live objects. Reject accessors and mutable class instances. */
export function snapshot<T>(value: T, parents = new Set<object>()): T {
	if (value === null || ["undefined", "string", "number", "boolean"].includes(typeof value)) { return value; }
	if (typeof value !== "object" || parents.has(value)) { throw new TypeError("Expected plain render data"); }
	const array = Array.isArray(value);
	const prototype = Object.getPrototypeOf(value);
	if (!array && prototype !== Object.prototype && prototype !== null) {
		throw new TypeError("Expected a plain record");
	}
	parents.add(value);
	const copy = array ? new Array(value.length) : {};
	for (const key of Object.keys(value)) {
		const property = Object.getOwnPropertyDescriptor(value, key)!;
		if (!("value" in property)) { throw new TypeError("Render data cannot contain getters"); }
		Object.defineProperty(copy, key, {enumerable: true, value: snapshot(property.value, parents)});
	}
	parents.delete(value);
	return Object.freeze(copy) as T;
}

export const visible = (info: FieldInfo) => info.visibility !== "legacy";

const contentInfo = snapshot(slot);
const unloaded: Resolved = Object.freeze({
	kind: "pluginLabel", description: "Unavailable server variable", missing: "blank", value: undefined,
});
const qualified = /^(?!plugin\.)[a-z][a-z0-9_]{0,63}\.[a-z][a-z0-9_]{0,63}$/;

type ServerFields = Readonly<Record<string, TemplateVariable<unknown, "pluginLabel">>>;
interface Entry<D> {
	info: FieldInfo;
	read: TemplateVariable<D>["read"];
	event: boolean;
}

/** Build once per definition. Aliases share an entry. Only a render owns values. */
export function variablesFor<D>(fields: Fields<D>, providers: ServerFields = {}) {
	const names = new Map<string, Entry<D>>();
	function add(name: string, variable: TemplateVariable<D>, event: boolean) {
		const {read, ...metadata} = variable;
		const entry = {read, info: snapshot(metadata), event};
		for (const key of [name, ...entry.info.aliases ?? []]) {
			if (key === "content" || names.has(key)) { throw new Error(`Duplicate variable: ${key}`); }
			names.set(key, entry);
		}
	}
	for (const [name, field] of Object.entries({...server, ...clocks})) { add(name, field, false); }
	for (const [name, field] of Object.entries(fields)) {
		if (!validName(name.replace(/^plugin\./, ""))) { throw new Error(`Invalid event variable: ${name}`); }
		if (field.aliases?.some(alias => !validName(alias))) { throw new Error("Invalid variable alias"); }
		add(name, field, true);
	}
	for (const [name, field] of Object.entries(providers)) {
		if (!qualified.test(name) || !name.split(".").every(validName) || field.aliases?.length) {
			throw new Error(`Invalid server variable: ${name}`);
		}
		// Only this adapter may run live server callbacks. A preview always reads the declared example.
		const {read, example} = field;
		add(name, {
			...field, read: input => (input.mode === "preview" ? {label: example ?? ""} : read(input)),
		}, false);
	}

	return (input: RenderInput<D>, shared?: (name: string) => string | undefined,
		examples?: Readonly<Record<string, string>>): RenderContext<D> => {
		const state = snapshot(input);
		const cache = new Map<Entry<D>, Resolved>();
		const local = new Map<string, Entry<D>>();
		function read(entry: Entry<D>) {
			if (entry.info.kind !== "pluginLabel") { return entry.read(state); }
			// Copy nested icon hints too. A bad provider result fails only this field, once.
			try { return snapshot(entry.read(state)); } catch { return undefined; }
		}
		function resolve(entry: Entry<D>): Resolved {
			const cached = cache.get(entry);
			if (cached) { return cached; }
			// The metadata and reader came from the same discriminated TemplateVariable in add().
			const result = Object.freeze({...entry.info, value: read(entry)}) as Resolved;
			cache.set(entry, result);
			return result;
		}
		function bind(frame: Frame): VariableResolver {
			const layout = frame.scope === "layout";
			const content = frame.scope === "default"
				? undefined : Object.freeze({...contentInfo, value: frame.content});
			const lookup = (name: string) => {
				let entry = names.get(name) ?? local.get(name);
				if (!entry && qualified.test(name) && (shared || examples)) {
					entry = {info: unloaded, event: false, read: () => ({
						label: (state.mode === "preview" ? examples?.[name] : shared?.(name)) ?? "",
					})};
					local.set(name, entry);
				}
				return layout && entry?.event ? undefined : entry;
			};
			return Object.freeze({
				describe(name: string) {
					if (name === "content") { return content && contentInfo; }
					// Only declared fields have metadata. Runtime resolution also tolerates unloaded providers.
					const entry = names.get(name);
					return layout && entry?.event ? undefined : entry?.info;
				},
				resolve(name: string) {
					if (name === "content") { return content; }
					const entry = lookup(name);
					if (entry) { return resolve(entry); }
					return qualified.test(name) ? unloaded : undefined;
				},
			});
		}
		return Object.freeze({...state, bind});
	};
}
