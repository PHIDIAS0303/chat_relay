// FROZEN once a release has `chatRelay`. A plugin that uses every option of its first version.
// Plugins like this are in use and nobody updates them with Chat Relay. Never edit this file to make a test pass.
export default function plugin() {
	let announce;
	return {
		chatRelay: {
			events: {
				session_ended: {
					subscribe: send => { announce = send; return () => { announce = undefined; }; },
					template: "{player} built {built} on {instance_name} (score {score})",
					variables: {score: session => session.built - session.removed},
					label: "Session ended",
					description: "Announce a finished session.",
					example: {player: "Ada", built: 30, removed: 10},
					defaults: {enabled: true, channel: "maintenance"},
				},
			},
			serverVariables: {nickname: instance => `Server ${instance.id}`},
		},
		finish: (instance, player) => announce?.(instance, {player, built: 1250, removed: 50, secret: "private"}),
	};
}
