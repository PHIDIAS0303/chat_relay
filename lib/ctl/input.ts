import {readFile} from "node:fs/promises";
import {text} from "node:stream/consumers";
import {CommandError} from "@clusterio/lib";

export async function input(file: string) {
	// yargs delivers the positional "-" as an empty string, but --file - is a literal dash.
	if (file === "-" || file === "") { return text(process.stdin); }
	try {
		return await readFile(file, "utf8");
	} catch {
		throw new CommandError("Cannot read input file");
	}
}

export async function inputJson(file: string): Promise<unknown> {
	const raw = await input(file);
	try {
		return JSON.parse(raw.replace(/^\uFEFF/, ""));
	} catch {
		throw new CommandError("Invalid Chat Relay JSON");
	}
}
