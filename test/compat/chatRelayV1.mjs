// FROZEN. A plugin written for Chat Relay 2.2.0, the first release with `chatRelayV1`.
// Plugins like this are in use and nobody updates them with Chat Relay. Never edit this file to make a test pass.
export default function plugin() {
	let publish;
	return {
		chatRelayV1: {
			events: [{
				name: "session_ended",
				label: "Session ended",
				description: "Announce a finished session.",
				message: "{player} exported {item} ({count})",
				sample: {player: "Ada", item: "Iron plate", count: 30},
			}],
			subscribe(emit) {
				publish = emit;
				return () => { if (publish === emit) { publish = undefined; } };
			},
		},
		finish: (instance, player) => publish?.(instance, "session_ended", {player, item: "Iron plate", count: 1250}, {
			item: {category: "item", id: "iron-plate"},
		}),
	};
}
