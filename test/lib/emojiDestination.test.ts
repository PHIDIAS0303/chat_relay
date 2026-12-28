import {Address, MessageRequest} from "@clusterio/lib";
import {Check as matches} from "@sinclair/typebox/value";
import {describe, expect, it, vi} from "vitest";
import {checkedUser} from "../fakes.js";
import {PackIconDoctorRequest, PlanIconSyncRequest, plugin} from "../../index.js";

const serverId = "100000000000000002";
const source = {packId: 77};
const selection = [{category: "item", id: "iron-plate"}] as const;
const permission = "chat_relay.server_emojis.manage";

describe("emoji destinations", () => {
	it("keeps the app as the default and binds the server on both reads and reviews", () => {
		const query = new PackIconDoctorRequest(77, serverId);
		const request = new PlanIconSyncRequest(source, [...selection], serverId);
		for (const [message, value] of [[PackIconDoctorRequest, query], [PlanIconSyncRequest, request]] as const) {
			const json = JSON.parse(JSON.stringify(value));
			expect(json.serverId).toBe(serverId);
			expect(matches(message.jsonSchema, json)).toBe(true);
			expect(message.fromJSON(json).serverId).toBe(serverId);
			for (const invalid of [null, "", 1, "-1", "1234", "server", `../${serverId}`]) {
				expect(matches(message.jsonSchema, {...json, serverId: invalid})).toBe(false);
			}
			delete json.serverId;
			expect(matches(message.jsonSchema, json)).toBe(true);
			expect(message.fromJSON(json).serverId).toBeUndefined();
		}
	});

	it("requires an extra opt-in permission before reading or planning a server inventory", () => {
		const checkPermission = vi.fn((name: string) => {
			if (name === permission) { throw new Error("Denied"); }
		});
		const user = checkedUser({checkPermission});
		const message = (data: object) => new MessageRequest(1, new Address(Address.control, 1),
			new Address(Address.controller, 0), "test", data);
		for (const request of [PackIconDoctorRequest, PlanIconSyncRequest]) {
			expect(() => request.permission(user, message(source))).not.toThrow();
			expect(() => request.permission(user, message({...source, serverId}))).toThrow("Denied");
		}
		expect(plugin.permissions).toContainEqual(expect.objectContaining({name: permission, grantByDefault: false}));
	});
});
