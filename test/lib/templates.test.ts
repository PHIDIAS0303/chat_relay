import {describe, expect, it} from "vitest";
import {plugin} from "../../index.js";
import {MessageTemplate} from "../../lib/messages.js";
import {previewEvents, testEvents} from "../../lib/samples.js";
import {exportSettings} from "../../lib/transfer.js";

describe("built-in event templates", () => {
	it("keeps the registered fields and the order of exported overrides", () => {
		const fields = Object.keys(plugin.controllerConfigFields!);
		expect(fields).toHaveLength(59);
		expect(fields.filter(key => key.includes("template"))).toHaveLength(15);
		const keys = Object.keys(exportSettings(null, {}));
		expect(keys).toHaveLength(52);
		expect(keys.slice(6, 9)).toEqual(["message_template", "player_chat_template", "ping_coordinates"]);
		expect(keys.slice(-10)).toEqual([
			"template_instance_status", "template_player_joins", "template_host_connections",
			"template_player_leaves", "template_autosaves", "template_player_kicks", "template_player_deaths",
			"template_achievements", "template_rocket_launched", "template_research_finished",
		]);
	});

	it("lists Chat first in preview and only routable events in Send test", () => {
		const labels = [
			"Instance status", "Player joins", "Host connections", "Player leaves", "Autosaves",
			"Player kicks", "Player deaths", "Achievements", "Rocket launched", "Research Complete",
		];
		expect(testEvents.map(event => event.label)).toEqual(labels);
		expect(previewEvents.map(event => event.label)).toEqual([
			"Chat", ...labels, "Player transfer", "Player reconnect",
		]);
	});

	it("keeps the shared sender token literal and escapes the names of the host and the instance", () => {
		const shared = "{host_name}|{instance_name} {user} {content}";
		const format = MessageTemplate.parse(shared, {hostName: "Dev_*One*", playerChat: "{user} > {content}"});
		expect(format.renderChat("Dev_*One*", "unattributed", 0)).toBe(
			"Dev\\_\\*One\\*|Dev\\_\\*One\\* {user} unattributed",
		);
		expect(format.renderChat("Dev_*One*", "**`Ada`**: hi", 0)).toBe("Ada > hi");
	});
});
