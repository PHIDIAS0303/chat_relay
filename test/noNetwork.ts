import {getGlobalDispatcher, MockAgent, setGlobalDispatcher} from "undici";
import {afterAll, afterEach} from "vitest";

// Block fetch and discord.js in Vitest, including requests whose errors Chat Relay catches.

const strayRequests: string[] = [];
const before = getGlobalDispatcher();
const agent = new MockAgent();
agent.disableNetConnect();
agent.get(/./).intercept({path: () => true, method: () => true}).reply(({method}) => {
	// A URL may include an invite or other private data.
	const request = String(method);
	strayRequests.push(request);
	throw new Error(`No network in tests: ${request}`);
}).persist();
setGlobalDispatcher(agent);

function check(): void {
	const stray = strayRequests.splice(0);
	if (stray.length) { throw new Error(`Requests to the real network:\n${stray.join("\n")}`); }
}
afterEach(check);
// For what a test sent while it was cleaned up, or after its end.
afterAll(async () => {
	setGlobalDispatcher(before);
	await agent.close();
	check();
});
