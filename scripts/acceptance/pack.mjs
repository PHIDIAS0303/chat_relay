import {createHash} from "node:crypto";
import {mkdir, readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";

const scenarios = [
	{
		title: "Notifications",
		caption: "Use the pencil beside an event to edit its message. Joins and leaves share routing but " +
			"have separate editors. The rocket template lists the launch milestones.",
		shots: {
			notifications: "Check the separate join and leave pencils and the transfer switch.",
			rocket: "Check the milestone sequence and the 100-rocket preview.",
		},
	},
	{
		title: "Map pings",
		caption: "Coordinates can include a map when Atlas authorizes the destination. Otherwise the message " +
			"keeps the coordinates alone. Compare the sample map, guide, As typed and Off.",
		shots: {
			coordinates: "Check the readable coordinates and red marker in the sample map.",
			guide: "Check the enhanced pings guide on hover.",
			raw: "As typed keeps the original GPS tag.",
			off: "Off keeps the chat message and hides the ping.",
		},
	},
	{
		title: "Shared emojis",
		caption: "Iron plate and Placed plate share artwork. Only Iron plate is linked in this example. " +
			"The Entities filter counts only selectable matches for bulk actions.",
		shots: {
			shared: "Check for one result with the iron_plate emoji.",
			links: "Check that the removal dialog lists Iron plate and excludes the unlinked entity.",
			entities: "Two matches, only the pump selectable.",
			mobile: "On a phone, a single unlinked alias has no bulk actions.",
		},
	},
	{
		title: "Transfers and reconnects",
		caption: "A transfer names both instances. A reconnect names the instance the player returned to. " +
			"Both samples show the destination’s online count.",
		shots: {
			transfer: "Ada moves from Nauvis Hub to Fulgora with 3 online.",
			reconnect: "Ada reconnects to Fulgora with 3 online.",
		},
	},
];

const digest = value => createHash("sha256").update(value).digest("hex").slice(0, 24);

// Both commands reconstruct the same posts. No filenames or captions come from a downloaded report.
export async function makePack(load) {
	const groups = await Promise.all(scenarios.map(async ({title, caption, shots}, index) => {
		const content = `**${index + 1}/${scenarios.length} · ${title}**\n${caption}\n_Dashboard sample data_`;
		const files = await Promise.all(Object.entries(shots).map(async ([key, description]) => {
			const name = `${key}.png`;
			const data = await load(name);
			if (!Buffer.isBuffer(data) || !data.length) { throw new Error(`Missing capture: ${name}`); }
			return {name, description, data};
		}));
		const fingerprint = files.map(({name, description, data}) => [name, description, digest(data)]);
		return {title, content, files, id: digest(JSON.stringify([content, fingerprint]))};
	}));
	return {groups, id: digest(JSON.stringify(groups.map(group => group.id)))};
}

async function reviewFiles(pack) {
	const sections = pack.groups.map(({title, content, files}) => ({
		title, content,
		images: files.map(({description, data}) => ({
			description, src: `data:image/png;base64,${data.toString("base64")}`,
		})),
	}));
	const template = await readFile(new URL("./review.html", import.meta.url), "utf8");
	const json = JSON.stringify({id: pack.id, sections}).replaceAll("<", "\\u003c");
	return {
		"captions.txt": pack.groups.map(g => g.content).join("\n\n"),
		"review.html": template.replace("/*PACK*/", () => json),
	};
}

export async function savePack(root, pack) {
	const folder = join(root, pack.id);
	await mkdir(folder, {recursive: true});
	for (const {name, data} of pack.groups.flatMap(group => group.files)) {
		await writeFile(join(folder, name), data);
	}
	for (const [name, text] of Object.entries(await reviewFiles(pack))) {
		await writeFile(join(folder, name), text);
	}
	return join(folder, "review.html");
}

export async function readPack(root, id) {
	if (!/^[a-f0-9]{24}$/.test(id)) { throw new Error("Expected a review ID from the checklist."); }
	const pack = await makePack(name => readFile(join(root, id, name)));
	if (pack.id !== id) { throw new Error("Screenshots or captions changed. Generate and review a new pack."); }
	for (const [name, expected] of Object.entries(await reviewFiles(pack))) {
		if (await readFile(join(root, id, name), "utf8") !== expected) {
			throw new Error(`${name} changed. Generate and review a new pack.`);
		}
	}
	return pack;
}
