// A plugin as its author would write it from docs/plugin-notifications.md. It never mentions Chat Relay's package.
export const plugin = {
	name: "session_stats",
	title: "Session stats",
	description: "Announces a player's session in the isolated game test.",
	controllerEntrypoint: "controller.js",
	controllerConfigFields: {
		// The test sets this in place of a message from a game.
		"session_stats.ended": {title: "Ended session", type: "string", optional: true},
	},
};
