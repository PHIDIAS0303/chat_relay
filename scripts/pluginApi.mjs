import {readFile} from "node:fs/promises";

/* The plugin interface has one source, lib/pluginApi.ts. Everything that describes it is generated from there. */

const text = comment => comment.replace(/^\s*\/?\*+\/?/gm, "").replace(/\*\/\s*$/, "").replace(/\s+/g, " ").trim();
const cell = value => value.replaceAll("|", "\\|");

/** The types without the build's source map. Plugin authors can copy this file. */
export function declaration(built) {
	const types = built.replace(/\r\n/g, "\n").replace(/\/\/# sourceMappingURL=.*\s*$/, "").trim();
	const header = "// Generated from lib/pluginApi.ts by pnpm run docs. The public interface for other plugins.";
	return `${header}\n${types}\n`;
}

/** The options of one interface. An option without a description is an error, so the reference is never incomplete. */
export function options(types, name) {
	const [, body] = types.split(new RegExp(`interface ${name}(?:<[^>]*>)? \\{\n`))[1]?.match(/^([^]*?)\n\}/) ?? [];
	if (!body) { throw new Error(`Missing interface ${name}`); }
	const found = [...body.matchAll(/(?:^|\n) {4}(\/\*\*[\s\S]*?\*\/)?\s*(\w+)(\??): ([^\n]*);/g)];
	return found.map(([, comment, option, optional, type]) => {
		if (!comment) { throw new Error(`Missing description of ${name}.${option}`); }
		return {option, required: !optional, type, about: text(comment)};
	});
}

function table(types, name) {
	return ["| Option | Type | What it does |", "| --- | --- | --- |", ...options(types, name).map(item => (
		`| \`${item.option}\`${item.required ? " (required)" : ""} | \`${cell(item.type)}\` | ${cell(item.about)} |`
	))].join("\n");
}

export function limits(max) {
	return ["| What | Limit |", "| --- | --- |",
		`| Events of one plugin | ${max.events} |`,
		`| Variables that one plugin offers to every template | ${max.shared} |`,
		`| Variables of one event, and places its template uses one | ${max.variables} |`,
		`| Default template | ${max.template} characters on one line, without a link or a mention |`,
		`| Text of one variable | ${max.value} characters, then it is shortened |`,
		`| Label and description | ${max.label} and ${max.description} characters |`,
		"| Names | `lower_snake_case`, up to 64 characters. `core`, `chat_relay`, `constructor` and `prototype` are " +
			"reserved |",
		`| Messages | ${max.burst} at once, then ${max.perSecond} per second, for all enabled events of your plugin ` +
			"together. The rest are dropped |",
	].join("\n");
}

/** Replace what is between the marks. The rest of the guide is written by hand. */
export function fill(guide, sections) {
	const nl = guide.includes("\r\n") ? "\r\n" : "\n";
	return Object.entries(sections).reduce((page, [name, content]) => {
		const marks = [`<!-- generated: ${name} -->`, `<!-- end: ${name} -->`];
		const [start, end] = marks.map(mark => page.indexOf(mark));
		if (start < 0 || end < start) { throw new Error(`Missing marks for ${name}`); }
		return `${page.slice(0, start)}${marks[0]}\n${content}\n${page.slice(end)}`.replace(/\r?\n/g, nl);
	}, guide);
}

export async function pluginPages(max) {
	const types = declaration(await readFile("dist/node/lib/pluginApi.d.ts", "utf8"));
	const guide = "docs/plugin-notifications.md";
	return {
		"docs/plugin-api.d.ts": types,
		[guide]: fill(await readFile(guide, "utf8"), {
			"event options": table(types, "EventDefinition"),
			"event defaults": table(types, "EventDefaults"),
			"chatRelay options": table(types, "ChatRelay"),
			limits: limits(max),
		}),
	};
}
