import {describe, expect, it} from "vitest";
import {formatItems} from "../../lib/items.js";
import {actionLine} from "../../lib/outbound.js";

const names = new Map([
	["item-name.processing-unit", "Processing unit"],
	["entity-name.assembling-machine-3", "Assembler III"],
	["quality-name.legendary", "Legendary"],
]);

function chat(text: string) {
	return actionLine("CHAT", `Ada: ${text}`, new Set())!.message;
}

describe("Factorio item links in Discord chat", () => {
	it("keeps explicit tiers readable with missing artwork and never invents a tier", () => {
		const line = chat("[item=gear][item=gear,quality=normal][item=gear,quality=rare]");
		const badge = {name: "cr_normal", id: "123456789012345678"};
		const shown = formatItems(line, names, (category, id) => (
			category === "quality" && id === "normal" ? badge : undefined
		), {qualityBadges: true});
		expect(shown).toBe("**`Ada`**: Gear Gear (<:cr_normal:123456789012345678> Normal) Gear (Rare)");
	});

	it("renders both location aliases, preserving literal tags and escaping translated names", () => {
		const line = chat("[planet=mod_base][space-location=gleba] [[planet=gleba] [planet=foo,quality=rare]");
		const locale = new Map([["space-location-name.mod_base", "**Base**"]]);
		expect(formatItems(line, locale)).toBe("**`Ada`**: \\*\\*Base\\*\\* Gleba " +
			"\\[\\[planet=gleba\\] \\[planet=foo,quality=rare\\]");
	});
	it("keeps the whole sentence, including explicit quality and adjacent links", () => {
		const message = chat("Bring [item=iron-plate][item=processing-unit,quality=legendary] please!");
		const ids: string[] = [];
		const result = formatItems(message, names, (_category, id) => {
			ids.push(id);
			return id === "iron-plate" ? {id: "123456789012345678", name: "cr_fe"} : undefined;
		});
		expect(result).toBe(
			"**`Ada`**: Bring <:cr_fe:123456789012345678> Iron plate Processing unit (Legendary) please!"
		);
		expect(ids).toEqual(["iron-plate", "processing-unit"]);
	});

	it("uses entity translations and distinguishes normal from other qualities of the same item", () => {
		const normal = "[item=assembling-machine-3,quality=normal]";
		const links = `${normal.repeat(2)}[item=assembling-machine-3,quality=rare][item=gear][item=copper-plate]`;
		expect(formatItems(chat(links), names)).toBe(
			"**`Ada`**: Assembler III (Normal) Assembler III (Normal) Assembler III (Rare) Gear Copper plate"
		);
	});

	it("keeps modded items readable without a pack, without exposing blueprints or markup", () => {
		const shout = "Ada: **need** [item=mod_part,quality=super-rare] [special-item=secret] <@123>";
		const line = actionLine("SHOUT", shout, new Set())!;
		expect(formatItems(line.message, names)).toBe(
			"**`Ada`**: \\*\\*need\\*\\* Mod part (Super rare) \\<blueprint\\> \\<@123\\>"
		);
	});

	it("leaves literal, malformed, unrelated and author tags alone", () => {
		const line = chat("[[item=iron-plate] [item=x,quality=] [item=../file] [item=x,count=20] [entity=x] [gps=1,2]");
		const message = line.replace("Ada", "\\[item=iron-plate\\]");
		expect(formatItems(message, names)).toBe(message);
	});

	it("escapes markup and refuses substitutions in localised text", () => {
		const unsafe = new Map([["item-name.plate", "**Steel**"], ["quality-name.rare", "[item=secret]"]]);
		expect(formatItems(chat("[item=plate,quality=rare]"), unsafe)).toBe("**`Ada`**: \\*\\*Steel\\*\\* (Rare)");
		expect(formatItems(chat("<:fake:123456789012345678>"), names)).toContain("\\<:fake:123456789012345678\\>");
	});
});
