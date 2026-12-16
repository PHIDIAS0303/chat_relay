/**
 * The features which can be configured from the web interface. Defaults must
 * match the lua side, test/features.test.js checks this.
 */

export type FeatureValue = boolean | number | string | string[] | null;

/** A setting, shaped like a clusterio config field so the config inputs can render it */
export type FeatureField = {
	name: string,
	title: string,
	description: string,
} & (
	| ScalarField<{ type: "boolean", default: boolean }>
	| ScalarField<{ type: "number", default: number | null, min?: number, unit?: string }>
	| ScalarField<{ type: "string", default: string | null, enum?: string[] }>
	/** Feature.list or Feature.set on the lua side, both are sent as a list */
	| { type: "string_list", default: string[] }
);

type ScalarField<T> = T & {
	/** Allows null, the lua side uses Feature.optional */
	optional?: boolean,
	/** Name of an input component registered with the web interface, such as "role" */
	inputComponent?: string,
};

export type Feature = {
	name: string,
	title: string,
	description: string,
	fields: FeatureField[],
};

function bool(name: string, title: string, description: string, value: boolean): FeatureField {
	return { name, title, description, type: "boolean", default: value };
}

function num(name: string, title: string, description: string, value: number, min?: number, unit?: string): FeatureField {
	return { name, title, description, type: "number", default: value, min, unit };
}

function str(name: string, title: string, description: string, value: string): FeatureField {
	return { name, title, description, type: "string", default: value };
}

function list(name: string, title: string, description: string, value: string[]): FeatureField {
	return { name, title, description, type: "string_list", default: value };
}

/** Id of a clusterio role, null when no role is picked */
function role(name: string, title: string, description: string): FeatureField {
	return { name, title, description, type: "number", default: null, optional: true, inputComponent: "role" };
}

export const features: Feature[] = [
	{
		name: "extra_logging",
		title: "Extra Logging",
		description: "Write rockets, deaths, research, joins, and leaves",
		fields: [
			bool("player_join", "Player join", "Enable event player join log", true),
			bool("player_left", "Player left", "Enable event player left log", true),
			bool("player_died", "Player died", "Enable event player died log", true),
			bool("rocket_launched", "Rocket launched", "Enable event rocket launched log", true),
			num("rocket_launch_display_rate", "Rocket log interval", "After the first few launches, log every this many rockets", 500, 1, "rockets"),
			bool("research_finished", "Research finished", "Enable event research finished log", true),
			bool("achievement_gained", "Achievement gained", "Enable event achievement gained log", true),
		],
	},
];

/** Check values against the fields of a feature, returning those which differ from their default */
export function validateFeatureValues(name: string, values: Record<string, FeatureValue>) {
	const feature = features.find(f => f.name === name);
	if (!feature) {
		throw new Error(`Unknown feature ${name}`);
	}

	const result: Record<string, FeatureValue> = {};
	for (const [key, value] of Object.entries(values)) {
		const field = feature.fields.find(f => f.name === key);
		if (!field) {
			throw new Error(`Feature ${name} has no setting ${key}`);
		}
		const error = fieldValueError(field, value);
		if (error) {
			throw new Error(`Setting ${key} of ${name} ${error}`);
		}
		if (!isDefaultValue(field, value)) {
			result[key] = value;
		}
	}
	return result;
}

/** Why a value does not fit a field, undefined when it does */
function fieldValueError(field: FeatureField, value: FeatureValue) {
	if (value === null) {
		return field.type === "string_list" || !field.optional ? "can not be null" : undefined;
	}
	switch (field.type) {
		case "string_list":
			if (!Array.isArray(value) || value.some(item => typeof item !== "string")) {
				return "must be a list of strings";
			}
			return undefined;
		case "number":
			if (typeof value !== "number" || !Number.isFinite(value)) {
				return "must be a finite number";
			}
			if (field.min !== undefined && value < field.min) {
				return `must be at least ${field.min}`;
			}
			return undefined;
		case "string":
			if (typeof value !== "string") {
				return "must be a string";
			}
			if (field.enum && !field.enum.includes(value)) {
				return `must be one of ${field.enum.join(", ")}`;
			}
			return undefined;
		default:
			return typeof value === field.type ? undefined : `must be a ${field.type}`;
	}
}

/** Check if two values are equal, lists are compared by content. */
export function sameValue(a: FeatureValue | undefined, b: FeatureValue | undefined) {
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((item, index) => item === b[index]);
	}
	return a === b;
}

export function isDefaultValue(field: FeatureField, value: FeatureValue) {
	return sameValue(value, field.default);
}

/** Split stored values into those which still fit a field and the names of the rest */
export function pruneFeatureValues(feature: Feature, values: Record<string, FeatureValue>) {
	const kept: Record<string, FeatureValue> = {};
	const dropped: string[] = [];
	for (const [key, value] of Object.entries(values)) {
		const field = feature.fields.find(f => f.name === key);
		if (field && !fieldValueError(field, value)) {
			kept[key] = value;
		} else {
			dropped.push(key);
		}
	}
	return { kept, dropped };
}
