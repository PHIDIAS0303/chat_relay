import {describe, expect, it} from "vitest";
import {formatItems, type ItemAssets} from "../../lib/items.js";
import {actionLine} from "../../lib/outbound.js";

const assets: ItemAssets = {
	names: new Map([
		["item-name.processing-unit", "Processing unit"],
		["entity-name.assembling-machine-3", "Assembler III"],
		["quality-name.legendary", "Legendary"],
	]),
	icon: (category, id) => `${category}/${id}`,
};

function chat(text: string) {
	return actionLine("CHAT", `Ada: ${text}`, new Set())!.message;
}

describe("Factorio item links in Discord chat", () => {
	it("keeps the whole sentence, including explicit quality and adjacent links", () => {
		const message = chat("Bring [item=iron-plate][item=processing-unit,quality=legendary] please!");
		expect(formatItems(message, assets)).toEqual({
			message: "**`Ada`**: Bring `Iron plate` `Processing unit · Legendary` please!",
			items: [
				{name: "Iron plate", icon: "item/iron-plate"},
				{
					name: "Processing unit", icon: "item/processing-unit",
					quality: "Legendary", qualityIcon: "quality/legendary",
				},
			],
		});
	});

	it("uses entity translations and distinguishes normal from other qualities of the same item", () => {
		const normal = "[item=assembling-machine-3,quality=normal]";
		const links = `${normal.repeat(2)}[item=assembling-machine-3,quality=rare][item=gear][item=copper-plate]`;
		const result = formatItems(chat(links), assets);
		expect(result.message).toContain("`Assembler III · Normal` `Assembler III · Normal` `Assembler III · Rare`");
		expect(result.message).toMatch(/`Gear` `Copper plate`$/);
		expect(result.items.map(item => item.quality)).toEqual(["Normal", "Rare", undefined]);
	});

	it("keeps modded items readable without a pack, without exposing blueprints or markup", () => {
		const shout = "Ada: **need** [item=mod_part,quality=super-rare] [special-item=secret] <@123>";
		const line = actionLine("SHOUT", shout, new Set())!;
		const result = formatItems(line.message, {names: new Map(), icon: () => undefined});
		expect(result).toEqual({
			items: [],
			message: "**`Ada`**: \\*\\*need\\*\\* `Mod part · Super rare` \\<blueprint\\> \\<@123\\>",
		});
	});

	it("leaves literal, malformed, unrelated and author tags alone", () => {
		const line = chat("[[item=iron-plate] [item=x,quality=] [item=../file] [item=x,count=20] [entity=x] [gps=1,2]");
		const message = line.replace("Ada", "\\[item=iron-plate\\]");
		expect(formatItems(message, assets)).toEqual({message, items: []});
	});

	it("keeps untrusted translations out of the code span and embed", () => {
		const names = new Map([["item-name.plate", "` <@123>"], ["quality-name.rare", "[item=secret]"]]);
		const result = formatItems(chat("[item=plate,quality=rare]"), {...assets, names});
		expect(result.message).toBe("**`Ada`**: `Plate · Rare`");
		expect(result.items[0]).toMatchObject({name: "Plate", quality: "Rare"});
	});
});
