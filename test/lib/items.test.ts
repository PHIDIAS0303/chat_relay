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
	it("uses only the exact synced tier, then the base item or just the name in a shout", () => {
		const line = actionLine("SHOUT", "Ada: [item=gear,quality=super_rare][item=gear,quality=rare]" +
			"[item=processing-unit,quality=legendary]", new Set())!;
		const lookups: [string, string | undefined][] = [];
		const text = formatItems(line.message, names, (_category, id, tier) => {
			lookups.push([id, tier]);
			if (id !== "gear") { return undefined; }
			if (tier === "super_rare") { return {name: "special", id: "123456789012345678"}; }
			return tier ? undefined : {name: "base", id: "123456789012345679"};
		});
		expect(text).toBe("**`Ada`**: <:special:123456789012345678> Gear " +
			"<:base:123456789012345679> Gear Processing unit");
		expect(lookups).toEqual([
			["gear", "super_rare"], ["gear", "rare"], ["gear", undefined],
			["processing-unit", "legendary"], ["processing-unit", undefined],
		]);
	});

	it("uses one verified composite, with the base icon for omitted, normal and unknown tiers", () => {
		const line = chat("[item=gear][item=gear,quality=normal][item=gear,quality=rare][item=gear,quality=other]");
		const base = {name: "gear", id: "123456789012345678"};
		const rare = {...base, name: "rare", id: "123456789012345679"};
		const shown = formatItems(line, names, (category, id, quality) => {
			expect([category, id]).toEqual(["item", "gear"]);
			expect(quality).not.toBe("normal");
			if (!quality) { return base; }
			return quality === "rare" ? rare : undefined;
		});
		const plain = "<:gear:123456789012345678> Gear";
		expect(shown).toBe(["**`Ada`**:", plain, plain, "<:rare:123456789012345679> Gear", plain].join(" "));
		expect(formatItems(line, names)).toBe("**`Ada`**: Gear Gear Gear Gear");
	});

	it("renders both location aliases, preserving literal tags and escaping translated names", () => {
		const line = chat("[planet=mod_base][space-location=gleba] [[planet=gleba] [planet=foo,quality=rare]");
		const locale = new Map([["space-location-name.mod_base", "**Base**"]]);
		expect(formatItems(line, locale)).toBe("**`Ada`**: \\*\\*Base\\*\\* Gleba " +
			"\\[\\[planet=gleba\\] \\[planet=foo,quality=rare\\]");
	});
	it("keeps the whole sentence when a neighboring item has no synced icon", () => {
		const message = chat("Bring [item=iron-plate][item=processing-unit,quality=legendary] please!");
		const result = formatItems(message, names, (_category, id) => (
			id === "iron-plate" ? {id: "123456789012345678", name: "cr_fe"} : undefined
		));
		expect(result).toBe(
			"**`Ada`**: Bring <:cr_fe:123456789012345678> Iron plate Processing unit please!"
		);
	});

	it("uses entity translations and hides tier labels for all variants", () => {
		const normal = "[item=assembling-machine-3,quality=normal]";
		const links = `${normal.repeat(2)}[item=assembling-machine-3,quality=rare][item=gear][item=copper-plate]`;
		expect(formatItems(chat(links), names)).toBe(
			"**`Ada`**: Assembler III Assembler III Assembler III Gear Copper plate"
		);
	});

	it("keeps modded items readable without a pack, without exposing blueprints or markup", () => {
		const shout = "Ada: **need** [item=mod_part,quality=super-rare] [special-item=secret] <@123>";
		const line = actionLine("SHOUT", shout, new Set())!;
		expect(formatItems(line.message, names)).toBe(
			"**`Ada`**: \\*\\*need\\*\\* Mod part \\<blueprint\\> \\<@123\\>"
		);
	});

	it("leaves literal, malformed, unrelated and author tags alone", () => {
		const line = chat("[[item=iron-plate] [item=x,quality=] [item=../file] [item=x,count=20] [entity=x] [gps=1,2]");
		const message = line.replace("Ada", "\\[item=iron-plate\\]");
		expect(formatItems(message, names)).toBe(message);
	});

	it("escapes markup and refuses substitutions in localised text", () => {
		const unsafe = new Map([["item-name.plate", "**Steel**"], ["quality-name.rare", "[item=secret]"]]);
		expect(formatItems(chat("[item=plate,quality=rare]"), unsafe)).toBe("**`Ada`**: \\*\\*Steel\\*\\*");
		expect(formatItems(chat("<:fake:123456789012345678>"), names)).toContain("\\<:fake:123456789012345678\\>");
	});
});
