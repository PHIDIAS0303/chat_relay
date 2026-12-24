import {describe, expect, it} from "vitest";
import {controllerConfig} from "./controller.js";
import {importSeed, runCtl} from "./ctlHost.js";

/* Maps beside coordinates, for clusters that run different versions. See docs/compatibility.md. */

const FIELD = "chat_relay.ping_maps";
const changed = {dryRun: false, changes: [`controller/${FIELD}`]};

describe("The map setting", () => {
	it("reads as on from a controller that does not have it yet", async () => {
		const config = controllerConfig();
		const older = () => {
			const {[FIELD]: _missing, ...fields} = config.toRemote("control");
			return fields;
		};
		expect(await runCtl(config, "set", {field: "ping-maps", value: "on"}, older))
			.toEqual({dryRun: false, changes: []});
		expect(await runCtl(config, "set", {field: "ping-maps", value: "off", dryRun: true}, older))
			.toEqual({...changed, dryRun: true});
	});

	it("makes an export version 2 when maps are off, which older versions refuse instead of ignoring", async () => {
		const exported = await runCtl(controllerConfig({[FIELD]: false}), "export", {});
		expect(exported).toMatchObject({version: 2, controller: {ping_maps: false}});
		const target = controllerConfig();
		expect(await importSeed(target, {ping_maps: false})).toEqual(changed);
		expect(target.get(FIELD)).toBe(false);
	});

	it("is left out of an export when maps are on, so that older versions can still import it", async () => {
		const exported = await runCtl(controllerConfig({[FIELD]: true}), "export", {});
		expect(exported).toMatchObject({version: 1});
		expect(exported).not.toHaveProperty("controller.ping_maps");
	});
});
