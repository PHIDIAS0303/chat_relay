import {Check as matches} from "@sinclair/typebox/value";
import {describe, expect, it, vi} from "vitest";
import {applicationEmojis} from "../../discord/emojis.js";
import {IconDoctorRequest} from "../../lib/iconReport.js";
import {
	ApplyIconSyncRequest, IconJobRequest, PlanIconSyncRequest, MANAGE_ICONS_PERMISSION, plugin,
} from "../../index.js";

const id = "123456789012345678";
const emoji = {id: "765432109876543210", name: "cr_test"};

describe("Discord application icons", () => {
	it("lists and creates application emojis without exposing uploader details", async () => {
		const route = `/applications/${id}/emojis`;
		const entry = {...emoji, user: {id}};
		const client = {get: vi.fn(async () => ({items: [entry]})), post: vi.fn(async () => entry)};
		const session = applicationEmojis(id, "fake", client);
		expect(await session.list()).toEqual([emoji]);
		expect(client.get).toHaveBeenCalledExactlyOnceWith(route);
		const png = Buffer.from("image");
		expect(await session.create(emoji.name, png)).toEqual(emoji);
		expect(client.post).toHaveBeenCalledExactlyOnceWith(route, {
			body: {name: emoji.name, image: `data:image/png;base64,${png.toString("base64")}`},
		});
	});

	it("never treats malformed inventory as empty or repeats a failed POST", async () => {
		const client = {
			get: vi.fn(async () => ({items: [{...emoji, id: "invalid"}]})),
			post: vi.fn(async () => { throw new Error("sensitive request"); }),
		};
		const session = applicationEmojis(id, "fake", client);
		await expect(session.list()).rejects.toThrow("Invalid");
		await expect(session.create(emoji.name, Buffer.alloc(1))).rejects.toThrow("Unconfirmed Discord emoji creation");
		expect(client.post).toHaveBeenCalledOnce();
	});

	it("allows only prototype selections for review and a review ID for apply", () => {
		const item = {category: "item", id: "iron-plate"};
		const plan = new PlanIconSyncRequest(1, [item]);
		expect(matches(PlanIconSyncRequest.jsonSchema, plan)).toBe(true);
		expect(matches(PlanIconSyncRequest.jsonSchema, {...plan, selection: [{...item, url: "file"}]})).toBe(false);
		const apply = new ApplyIconSyncRequest("12345678-1234-1234-1234-123456789012");
		expect(matches(ApplyIconSyncRequest.jsonSchema, apply)).toBe(true);
		expect(matches(ApplyIconSyncRequest.jsonSchema, {...apply, selection: [item]})).toBe(false);
	});

	it("allows inspection with config read and channel check access only", () => {
		const checkPermission = vi.fn();
		IconDoctorRequest.permission({checkPermission} as Parameters<typeof IconDoctorRequest.permission>[0]);
		expect(plugin.messages).toContain(IconDoctorRequest);
		expect(checkPermission.mock.calls).toEqual([
			["core.controller.get_config"], ["core.instance.get_config"], ["chat_relay.channel.check"],
		]);
		expect(matches(IconDoctorRequest.jsonSchema, {instanceId: 1, token: "ignored"})).toBe(false);
	});

	it("gates all management requests on controller editing and opt-in icon access", () => {
		expect(plugin.permissions).toContainEqual(expect.objectContaining({
			name: MANAGE_ICONS_PERMISSION, grantByDefault: false,
		}));
		for (const request of [PlanIconSyncRequest, ApplyIconSyncRequest, IconJobRequest]) {
			expect(plugin.messages).toContain(request);
			expect(request.src).toBe("control");
			const checkPermission = vi.fn();
			request.permission({checkPermission} as Parameters<typeof request.permission>[0]);
			expect(checkPermission.mock.calls).toEqual([["core.controller.update_config"], [MANAGE_ICONS_PERMISSION]]);
		}
	});
});
