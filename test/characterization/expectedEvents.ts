import baseline from "./events-721e0bb.json" with {type: "json"};

// The only approved additions to 721e0bb. Keep every original placeholder, example and message under test.
export const expectedEvents = baseline.events.map(event => {
	const {placeholders, examples} = event;
	switch (event.kind) {
		case "CHAT": return {...event, placeholders: [...placeholders, "message"]};
		case "KICK": return {
			...event, placeholders: [...placeholders, "reason"], examples: {...examples, reason: "Spamming"},
		};
		case "RESEARCH": return {
			...event, placeholders: placeholders.toSpliced(1, 0, "technology_name", "technology_level"),
			examples: {...examples, technology_name: "Mining productivity", technology_level: "6"},
		};
		default: return event;
	}
});
