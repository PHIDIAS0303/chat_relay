import {expect, it} from "vitest";
import type {ReportRow} from "../../lib/iconReport.js";
import {gridTabs} from "../../web/emojiLayout.js";

it("uses the ordinary shared-image rules for fluids and leaves blueprint parameters under Signals", () => {
	const rows: ReportRow[] = [];
	for (const [imageGroup, id] of ["steam", "water", "brine", "parameter-0"].entries()) {
		for (const category of ["item", "entity", "fluid"] as const) {
			rows.push({category, id, label: id, imageGroup, state: "new", conflict: false});
		}
	}
	const tabs = gridTabs({rows}, {packId: 1, revision: "test", groups: [
		{id: "other", label: "Other", png: "", rows: [["item:steam"]]},
		{id: "fluids", label: "Fluids", png: "", rows: [
			["fluid:brine", "fluid:water", "fluid:steam", "fluid:parameter-0"],
		]},
		{id: "signals", label: "Signals", png: "", rows: []},
	]});
	expect(tabs.map(t => [t.id, t.rows.flat().map(group => group.row.id)])).toEqual([
		["other", ["steam"]], ["fluids", ["brine", "water"]], ["signals", ["parameter-0"]],
	]);
});

it("orders shared chest icons by their item, even when entities sort first", () => {
	const rows: ReportRow[] = [];
	for (const [imageGroup, id] of ["iron-chest", "steel-chest", "wooden-chest"].entries()) {
		for (const category of ["entity", "item"] as const) {
			rows.push({id, category, label: id, imageGroup, state: "new", conflict: false});
		}
	}
	const [tab] = gridTabs({rows}, {packId: 1, revision: "test", groups: [{
		id: "logistics", label: "Logistics", png: "", rows: [[
			"entity:iron-chest", "entity:steel-chest", "entity:wooden-chest",
			"item:wooden-chest", "item:iron-chest", "item:steel-chest",
		]],
	}]});
	expect(tab.rows[0].map(group => group.row.id)).toEqual(["wooden-chest", "iron-chest", "steel-chest"]);
});
