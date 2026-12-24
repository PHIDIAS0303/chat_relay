export default async function({controller, logger}) {
	let announce;
	let warnModerators;

	controller.config.on("fieldChanged", (field, value) => {
		if (field !== "session_stats.ended" || !value) { return; }
		const session = JSON.parse(value);
		logger.info(`Stored the session of ${session.player}`);
		const instance = controller.instances.get(session.instanceId);
		if (!instance) { return; }
		announce?.(instance, session);
		if (session.removed > session.built) { warnModerators?.(instance, session); }
	});

	return {
		chatRelay: {
			events: {
				session_ended: {
					subscribe: send => { announce = send; },
					template: "{player} built {built} and removed {removed} (score {score})",
					variables: {score: session => session.built - session.removed},
				},
				mass_removal: {
					subscribe: send => { warnModerators = send; },
					template: "Check {player}: removed {removed}",
					defaults: {enabled: true},
				},
			},
			serverVariables: {
				nickname: instance => `Server *${instance.id}*`,
			},
		},
	};
}
