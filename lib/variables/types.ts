import type {TimestampStyle} from "../markup.js";
import type {PrototypeRef} from "../items.js";
import type {Fragment} from "./format.js";

export type Snapshot<T> = T extends (...args: never[]) => unknown ? never
	: T extends object ? {readonly [P in keyof T]: Snapshot<T[P]>} : T;

export type Source =
	| {readonly kind: "host", readonly hostName: string}
	| {
		readonly kind: "instance", readonly id: number, readonly instanceName: string,
		readonly hostName?: string, readonly version?: string, readonly port?: number | null,
		readonly whitelist?: boolean, readonly modPack?: string,
	};

export interface RenderInput<D> {
	readonly data: Snapshot<D>;
	readonly source: Source;
	readonly seconds: number;
	readonly mode: "preview" | "test" | "delivery";
}

export interface PluginLabel {
	readonly label: string;
	readonly ref?: PrototypeRef;
	/** Already verified relay artwork in the existing internal preview API. */
	readonly icon?: string;
}

export interface Values {
	text: string;
	serverName: string;
	inlineCode: string;
	number: number;
	timestamp: number;
	pluginLabel: PluginLabel;
	fragment: Fragment;
}

export type VariableKind = keyof Values;
type Options<K extends VariableKind> =
	K extends "number" ? {readonly grouping: boolean}
		: K extends "timestamp" ? {readonly clock: "discord" | "utc"} : unknown;

/** Only unavailable (undefined) uses this policy. Explicit absence (null) always leaves a blank. */
type Missing = "original" | "blank" | "literal" | "unknownText";
type ReadResult<T> = T | undefined | null;
export type VariableInfo<K extends VariableKind> = Options<K> & {
	readonly kind: K;
	readonly description: string;
	readonly example?: string;
	readonly missing: Missing;
	readonly aliases?: readonly string[];
	readonly visibility?: "public" | "legacy";
};

export type TemplateVariable<D, K extends VariableKind = VariableKind> = {
	[P in K]: VariableInfo<P> & {
		readonly read: (input: RenderInput<D>) => ReadResult<Values[P]>;
	}
}[K];

export type Fields<D> = Readonly<Record<string, TemplateVariable<D>>>;
export type FieldInfo = {[K in VariableKind]: VariableInfo<K>}[VariableKind];
export type Resolved<K extends VariableKind = VariableKind> = {
	[P in K]: VariableInfo<P> & {readonly value: ReadResult<Values[P]>}
}[K];

export interface VariableResolver {
	readonly describe: (name: string) => FieldInfo | undefined;
	readonly resolve: (name: string) => Resolved | undefined;
}

export type Frame =
	| {readonly scope: "default"}
	| {readonly scope: "body" | "layout", readonly content: Fragment};

export interface RenderContext<D> extends RenderInput<D> {
	readonly bind: (frame: Frame) => VariableResolver;
}

export interface VariableUse {
	readonly inCode: boolean;
	readonly bold: boolean;
	readonly style?: TimestampStyle;
}

export type Formatters = {
	readonly [K in VariableKind]: (value: Values[K], info: VariableInfo<K>, use: VariableUse) => Fragment;
};
