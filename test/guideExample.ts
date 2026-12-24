/* The TypeScript example in docs/plugin-notifications.md, for the compiler. pluginGuide.test.ts compares the two. */
import type {ChatRelay, Send} from "../lib/pluginApi.js";

interface Events {
	session_ended: Session; // What you pass to `send`. Use `undefined` for an event without data.
}

let announce: Send<Session> | undefined;

const chatRelay = {
	events: {
		session_ended: {subscribe: send => { announce = send; }, template: "{player} left"},
	},
} satisfies ChatRelay<Events>;

// What stands for the author's own code.
interface Session {player: string}
export {announce, chatRelay};
