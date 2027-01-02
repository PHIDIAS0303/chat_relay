import {vi} from "vitest";
import {Relay} from "../relay.js";

/**
 * Returns a function that waits for every notice that was started, also one that is not posted. The controller makes
 * its relay itself and does not wait for notices, so this keeps the promises that it was given.
 */
export function watchDeliveries() {
	const {prototype} = Relay;
	const notices = [
		vi.spyOn(prototype, "pluginNotice"), vi.spyOn(prototype, "instanceStatusChanged"),
		vi.spyOn(prototype, "hostEvent"),
	];
	return async () => { await Promise.all(notices.flatMap(({mock}) => mock.results.map(({value}) => value))); };
}
