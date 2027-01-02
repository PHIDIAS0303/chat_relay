import {vi} from "vitest";
import {Relay} from "../relay.js";

// Private, because nothing in the controller waits for a notice. Tests only wait for it and check what Discord shows.
const dispatcher = Relay.prototype as unknown as {dispatch(event: object): Promise<void>};

/** Returns a function that waits until Discord has answered every message that was started. */
export function watchDeliveries() {
	const dispatch = vi.spyOn(dispatcher, "dispatch");
	// The relay logs a failure itself.
	return async () => { await Promise.allSettled(dispatch.mock.results.map(({value}) => value)); };
}
