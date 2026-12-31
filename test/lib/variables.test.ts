import {describe, expect, expectTypeOf, it, vi} from "vitest";
import {BASE_VARIABLES} from "../../lib/baseVariables.js";
import {TIMESTAMP_STYLES} from "../../lib/markup.js";
import {MessageTemplate} from "../../lib/messages.js";
import {variablesFor, visible} from "../../lib/variables/context.js";
import {formatFrame, formatters, inlineCode, phrase, plainText, type Fragment} from "../../lib/variables/format.js";
import {online, user} from "../../lib/variables/player.js";
import type {Fields, PluginLabel, Snapshot, TemplateVariable} from "../../lib/variables/types.js";

const source = {
	kind: "instance", id: 1, instanceName: "A_b <:ok:111111111111111111>", hostName: "Host_1",
	whitelist: false, port: 34200, version: " 2.0.77 ", modPack: "Pack\nOne",
} as const;
const input = {data: {}, source, seconds: 123, mode: "delivery"} as const;
const table = formatters();
const serverName = {
	kind: "pluginLabel", description: "Server", example: "Example", missing: "blank",
} as const;

describe("one render across frames", () => {
	it("reads a server variable once across the default, override and layout, then refreshes", () => {
		let reads = 0;
		const begin = variablesFor({user}, {
			"server_list.name": {...serverName, read: () => { reads += 1; return {label: String(reads)}; }},
		});
		const render = () => {
			const ctx = begin({...input, data: {player: "A_b"}});
			const first = ctx.bind({scope: "default"});
			expect(first.describe("server_list.name")).toEqual(serverName);
			expect(first.describe("content")).toBeUndefined();
			const content = formatFrame("{user} {server_list.name}", first, table)!;
			const body = ctx.bind({scope: "body", content});
			expect(body.describe("content")?.kind).toBe("fragment");
			const edited = formatFrame("{server_list.name} {server_list.name} {content}", body, table)!;
			const layout = ctx.bind({scope: "layout", content: edited});
			expect(layout.describe("user")).toBeUndefined();
			expect(body.resolve("content")?.value).toBe(content);
			expect(layout.resolve("content")?.value).toBe(edited);
			return formatFrame("{server_list.name}: {content} {user}", layout, table)?.text;
		};
		expect(render()).toBe("1: 1 1 A\\_b 1 {user}");
		expect(reads).toBe(1);
		expect(render()).toBe("2: 2 2 A\\_b 2 {user}");
		expect(reads).toBe(2);
	});

	it("keeps preview and discovery offline and caches failures and missing values", () => {
		const failed = vi.fn(() => { throw new Error("provider error"); });
		const missing = vi.fn(() => undefined);
		const getter = vi.fn(() => "unsafe");
		const invalid = vi.fn(() => ({get label() { return getter(); }}));
		const begin = variablesFor({}, {
			"server_list.name": {...serverName, read: failed},
			"server_list.mode": {...serverName, example: undefined, read: missing},
			"server_list.invalid": {...serverName, read: invalid},
		});
		const preview = begin({...input, mode: "preview"}).bind({scope: "default"});
		const live = begin(input).bind({scope: "default"});
		expect(live.describe("server_list.name")).not.toHaveProperty("read");
		expect(formatFrame("{server_list.name}", preview, table)?.text).toBe("Example");
		expect(formatFrame("<{server_list.mode}>", preview, table)?.text).toBe("<>");
		expect(failed).not.toHaveBeenCalled();
		expect(missing).not.toHaveBeenCalled();
		const template = "{server_list.name}{server_list.mode} {gone.name} {plugin.gone} {other} `{gone.x}`";
		for (let i = 0; i < 2; i++) {
			expect(formatFrame(template, live, table)?.text).toBe("  {plugin.gone} {other} ` `");
			expect(formatFrame("ok{server_list.invalid}", live, table)?.text).toBe("ok");
		}
		expect(invalid).toHaveBeenCalledTimes(1);
		expect(getter).not.toHaveBeenCalled();
		expect(failed).toHaveBeenCalledTimes(1);
		expect(missing).toHaveBeenCalledTimes(1);
		expect(live.resolve("gone.name")).toMatchObject({missing: "blank", value: undefined});
		expect(live.resolve("plugin.gone")).toBeUndefined();
	});

	it("owns frozen data including arrays, source and provider results without freezing the caller", () => {
		const data = {items: [{name: "first"}]};
		const local = {...source};
		const label = {label: "label", ref: {category: "item" as const, id: "iron"}};
		const begin = variablesFor<typeof data>({}, {"demo.item": {...serverName, read: () => label}});
		const ctx = begin({...input, data, source: local});
		data.items[0].name = "second";
		expect(Reflect.set(local, "id", 2)).toBe(true);
		expect(ctx.source).toEqual(source);
		expect(ctx.data.items[0].name).toBe("first");
		const frame = ctx.bind({scope: "default"});
		const result = frame.resolve("demo.item");
		label.ref.id = "copper";
		expect(result?.value).toMatchObject({ref: {id: "iron"}});
		const owned = [ctx, ctx.source, ctx.data, ctx.data.items, ctx.data.items[0], frame, result, result?.value];
		for (const value of owned) {
			expect(Object.isFrozen(value)).toBe(true);
		}
	});

	it("rejects live objects, callbacks, getters and cycles at the snapshot boundary", () => {
		const begin = variablesFor<unknown>({});
		const read = vi.fn();
		const cycle: Record<string, unknown> = {};
		cycle.data = cycle;
		for (const data of [new Map(), {callback: read}, {get value() { return read(); }}, cycle]) {
			expect(() => begin({...input, data})).toThrow(TypeError);
		}
		expect(read).not.toHaveBeenCalled();
	});
});

describe("variable metadata and scope", () => {
	it("keeps the brand, snapshot and kind constraints in the compiled contract", () => {
		expectTypeOf<PluginLabel>().not.toExtend<Fragment>();
		expectTypeOf<{text: string, code: string}>().not.toExtend<Fragment>();
		expectTypeOf<Snapshot<{items: {name: string}[]}>>().toEqualTypeOf<{
			readonly items: readonly {readonly name: string}[],
		}>();
		type Numeric = TemplateVariable<{online: number}, "number">;
		expectTypeOf<() => string>().not.toExtend<Numeric["read"]>();
		expectTypeOf<Omit<Numeric, "grouping">>().not.toExtend<Numeric>();
	});

	it("distinguishes unavailable, absent, empty, zero and unknown without treating legacy as an alias", () => {
		type Data = {value?: number | null, player?: string};
		const begin = variablesFor<Data>({
			old: {...user, visibility: "legacy", read: () => "Label 6"},
			label: {...user, read: () => "Label"},
			detail: {...online, read: ({data}) => data.value},
			empty: {...user, read: () => ""},
		});
		const frame = (data: Data) => begin({...input, data}).bind({scope: "default"});
		const names = ["old", "label", "detail"].filter(name => visible(frame({}).describe(name)!));
		expect(names).toEqual(["label", "detail"]);
		const template = "Custom {old}/{label}/{detail}/{empty}/{unknown}";
		expect(formatFrame(template, frame({}), table)).toBeUndefined();
		expect(formatFrame(template, frame({value: null}), table)?.text).toBe("Custom Label 6/Label///{unknown}");
		expect(formatFrame(template, frame({value: 0}), table)?.text).toBe("Custom Label 6/Label/0//{unknown}");
		expect(formatFrame("{label}", frame({}), table)?.text).toBe("Label");
	});

	it("keeps provider-local aliases separate from reserved names and forbids collisions", () => {
		const read = vi.fn(() => ({label: "Event"}));
		const field = {...serverName, read};
		const begin = variablesFor({
			"plugin.user": {...field, aliases: ["user"]}, "plugin.content": field,
		});
		const body = begin(input).bind({scope: "body", content: plainText("Body")});
		expect(body.resolve("user")).toBe(body.resolve("plugin.user"));
		expect(read).toHaveBeenCalledTimes(1);
		expect(formatFrame("{plugin.content}/{content}", body, table)?.text).toBe("Event/Body");
		for (const alias of ["content", "utc", "utctime", "host_name", "bad.name", "user"]) {
			expect(() => variablesFor({user, other: {...user, aliases: [alias]}})).toThrow();
		}
		expect(() => variablesFor({}, {"plugin.name": field})).toThrow();
		expect(() => variablesFor({"other.field": field})).toThrow();
	});
});

describe("formatting by kind, independent of event and field names", () => {
	it("normalizes server names once, including whitespace around hidden controls", () => {
		const name = "A \u202e B";
		const template = "{instance_name} {content}";
		const frame = variablesFor({})({...input, source: {...source, instanceName: name}})
			.bind({scope: "body", content: plainText("Body")});
		expect(formatFrame(template, frame, table)?.text).toBe("A  B Body");
		expect(MessageTemplate.parse(template).render(name, "Body", 0)).toBe("A  B Body");
	});

	it("matches existing server formatting, legacy clock spellings and every style", () => {
		const templates = [
			[...BASE_VARIABLES.keys()].map(key => `{${key}}`).join(" "),
			...TIMESTAMP_STYLES.map(style => `{content} {datetime:${style}} {utctime:${style}}`),
			"{content} {utc:R} {servertime:T} {utc:Z} {host_name:R}",
		];
		const frame = variablesFor({})(input).bind({scope: "body", content: plainText("Body")});
		expect(frame.resolve("utc")).toBe(frame.resolve("utctime"));
		expect(frame.resolve("utc")).toBe(frame.resolve("servertime"));
		for (const template of templates) {
			const old = MessageTemplate.parse(template, {instance: source, hostName: source.hostName});
			expect(old.isFallback).toBe(false);
			expect(formatFrame(template, frame, table)?.text)
				.toBe(old.render(source.instanceName, "Body", input.seconds));
		}
		const host = variablesFor({})({...input, source: {kind: "host", hostName: "Host_a"}}).bind({scope: "default"});
		expect(formatFrame("{instance_name} {instance_port} {instance_whitelist}", host, table)?.text)
			.toBe("Host\\_a Unknown Unknown");
	});

	it("composes code spans once and preserves opaque content", () => {
		const fields = {
			save: {kind: "inlineCode", description: "File", missing: "original", read: () => "a_\n`b"},
			action: {
				kind: "fragment", description: "Phrase", missing: "original",
				read: () => phrase(plainText("was killed by "), inlineCode("A_da")),
			},
			online, total: {...online, grouping: true}, user,
		} satisfies Fields<{online: number, player: string}>;
		const ctx = variablesFor<{online: number, player: string}>(fields)({
			...input, data: {online: 1000, player: "{online} $& A_b"},
		});
		const body = ctx.bind({scope: "default"});
		const text = formatFrame("{save} / `{save}` / {action} / `{action}` / {online} {total}", body, table);
		expect(text?.text).toBe("`a_b` / `a_b` / was killed by `A_da` / `was killed by A_da` / 1000 1,000");
		expect(formatFrame("`**{action}**`", body, table)?.text).toBe("`**was killed by A_da**`");
		const content = formatFrame("**{user}**", body, table)!;
		const layout = ctx.bind({scope: "layout", content});
		expect(formatFrame("**{content}**", layout, table)?.text).toBe("**{online} $& A\\_b**");
	});

	it("uses destination-specific icons only outside code and leaves a safe label on lookup failure", () => {
		const value: PluginLabel = {label: "@everyone A_b", ref: {category: "item", id: "iron"}};
		const frame = variablesFor({item: {...serverName, read: () => value}})(input).bind({scope: "default"});
		const lookup = vi.fn(() => ({name: "iron", id: "123456789012345678"}));
		const text = formatFrame("{item} `{item}`", frame, formatters(lookup));
		expect(text?.text).toBe("<:iron:123456789012345678> @\u200beveryone A\\_b `@everyone A_b`");
		expect(lookup).toHaveBeenCalledExactlyOnceWith("item", "iron");
		expect(formatFrame("{item}", frame, table)?.text).toBe("@\u200beveryone A\\_b");
		const offline = formatters(() => { throw new Error("offline"); });
		expect(formatFrame("{item}", frame, offline)?.text).toBe("@\u200beveryone A\\_b");
	});
});
