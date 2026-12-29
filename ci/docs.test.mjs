import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {Command, CommandTree} from "@clusterio/lib";
import {cliPage, update} from "../scripts/docs.mjs";
import {declaration, fill, options} from "../scripts/pluginApi.mjs";

test("CLI reference follows nested help, aliases and required flags without running commands", () => {
	const root = new CommandTree({name: "demo", alias: ["example"], description: "Demo"});
	const group = new CommandTree({name: "icons", alias: ["art"], description: "Icon commands"});
	root.add(group);
	group.add(new Command({
		definition: [["show <item>", "view"], "Inspect an icon", y => {
			y.positional("item", {type: "string", describe: "Prototype name"})
				.option("id", {type: "number", demandOption: true, describe: "Instance ID"})
				.option("json", {type: "boolean", describe: "Output JSON"});
		}],
		handler: () => assert.fail("must never run"),
	}));
	const page = cliPage(root);
	assert.equal(page.match(/Inspect an icon/g).length, 1);
	assert.ok(page.includes("`clusterioctl demo icons show <item> --id <number>`"));
	assert.ok(page.includes("[show](#icons-show)"));
	assert.ok(page.includes("### icons show\n"));
	assert.ok(page.includes("`example`"));
	assert.ok(page.includes("`art`"));
	assert.ok(page.includes("`view`"));
	assert.ok(page.includes("`item` — Prototype name"));
	assert.ok(page.includes("`--id <number>` — Instance ID"));
	assert.ok(page.includes("`[--json]` — Output JSON"));
});

test("CLI usage distinguishes required alternatives from optional arguments", () => {
	const root = new CommandTree({name: "chat-relay", description: "Relay"});
	root.add(new Command({
		definition: ["token", "Change the token", y => {
			y.option("file", {type: "string", describe: "File path"})
				.option("clear", {type: "boolean", describe: "Remove it"});
		}],
		handler: () => assert.fail("must never run"),
	}));
	root.add(new Command({
		definition: ["export [file]", "Export settings", y => {
			y.positional("file", {type: "string", describe: "New file"});
		}],
		handler: () => assert.fail("must never run"),
	}));
	const page = cliPage(root);
	assert.ok(page.includes("`clusterioctl chat-relay token (--file <string> | --clear)`"));
	assert.ok(page.includes("`clusterioctl chat-relay export [file]`"));
	assert.ok(page.includes("[export](#export)"));
	assert.ok(!page.includes("`[--clear]`"));
});

test("check reports missing and stale pages without repairing them", async t => {
	const dir = await mkdtemp(join(tmpdir(), "chat-relay-docs-"));
	t.after(() => rm(dir, {recursive: true, force: true}));
	const path = join(dir, "cli.md");
	await assert.rejects(update(path, "first\n", true), /pnpm run docs/);
	await update(path, "first\n", false);
	await update(path, "first\n", true);
	await assert.rejects(update(path, "updated\n", true), /pnpm run docs/);
	assert.equal(await readFile(path, "utf8"), "first\n");
});

test("the plugin reference reads each option from its types and refuses one without a description", () => {
	const types = [
		"export interface Event<Data = any> {", "    /** The words. */", "    template: string;", "    /**",
		"     * Where it", "     * goes.", "     */", "    channel?: \"a\" | \"b\";", "}", "//# sourceMappingURL=x.map",
	].join("\r\n");
	const built = declaration(types);
	assert.ok(!built.includes("sourceMappingURL") && !built.includes("\r"));
	assert.deepEqual(options(built, "Event"), [
		{option: "template", required: true, type: "string", about: "The words."},
		{option: "channel", required: false, type: "\"a\" | \"b\"", about: "Where it goes."},
	]);
	const bare = built.replace("    /** The words. */\n", "");
	assert.throws(() => options(bare, "Event"), /Missing description of Event\.template/);
	assert.throws(() => options(built, "Other"), /Missing interface Other/);
	const page = "a\r\n<!-- generated: x -->\r\nold\r\n<!-- end: x -->\r\nb";
	assert.equal(fill(page, {x: "new"}), page.replace("old", "new"));
	assert.throws(() => fill("a", {x: "new"}), /Missing marks for x/);
});
