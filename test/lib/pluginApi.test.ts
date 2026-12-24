import {describe, expect, it} from "vitest";
import type {InstanceRecord} from "@clusterio/controller";
import type {ChatRelay, Send} from "../../contract.js";

/* The compiler checks these. Each `@ts-expect-error` fails the type check when its mistake is accepted. */

interface Session {player: string; built: number}
interface Events {session_ended: Session; day_ended: undefined}
const template = "Done";
const subscribe = () => {};

describe("The public types", () => {
	it("know the data of each event", () => {
		const offer = {
			events: {
				session_ended: {
					subscribe: send => {
						const use = (server: InstanceRecord) => {
							send(server, {player: "Ada", built: 1});
							// @ts-expect-error A misspelled field.
							send(server, {player: "Ada", bilt: 1});
							// @ts-expect-error No data.
							send(server);
							// @ts-expect-error An ID instead of the server's record.
							send(1, {player: "Ada", built: 1});
						};
						return () => { void use; };
					},
					template: "{player} built {double}",
					variables: {double: session => session.built * 2},
					example: {player: "Ada", built: 1},
				},
				day_ended: {subscribe: send => { void ((server: InstanceRecord) => send(server)); }, template},
			},
			serverVariables: {nickname: server => `Server ${server.id}`},
		} satisfies ChatRelay<Events>;
		expect(Object.keys(offer.events)).toEqual(["session_ended", "day_ended"]);
	});

	it("refuse a definition with a mistake", () => {
		const day = {subscribe, template};
		const mistakes = [
			// @ts-expect-error An event that was not declared.
			{events: {day_endd: day}} satisfies ChatRelay<{day_ended: undefined}>,
			// @ts-expect-error `events` misspelled.
			{event: {day_ended: day}} satisfies ChatRelay<{day_ended: undefined}>,
			// @ts-expect-error No template.
			{events: {day_ended: {subscribe}}} satisfies ChatRelay<{day_ended: undefined}>,
			// @ts-expect-error An async subscribe could send before anything can be posted.
			{events: {day_ended: {subscribe: async () => {}, template}}} satisfies ChatRelay<{day_ended: undefined}>,
			// @ts-expect-error A channel that does not exist.
			{events: {day_ended: {...day, defaults: {channel: "all"}}}} satisfies ChatRelay<{day_ended: undefined}>,
		];
		expect(mistakes).toHaveLength(5);
	});

	it("refuse a value that does not come from the data or the server", () => {
		type Offer = ChatRelay<{session_ended: Session}>;
		const session = {subscribe, template};
		const mistakes = [
			// @ts-expect-error A misspelled field of the data.
			{events: {session_ended: {...session, variables: {built: data => data.bilt}}}} satisfies Offer,
			// @ts-expect-error Neither text nor a number.
			{events: {session_ended: {...session, variables: {many: data => data.built > 9}}}} satisfies Offer,
			// @ts-expect-error A promise arrives too late.
			{events: {session_ended: {...session, variables: {built: async data => data.built}}}} satisfies Offer,
			// @ts-expect-error An example that is not like the data.
			{events: {session_ended: {...session, example: {player: "Ada"}}}} satisfies Offer,
			// @ts-expect-error A misspelled field of the server.
			{serverVariables: {nickname: server => server.nam}} satisfies ChatRelay,
			// @ts-expect-error Neither text nor a number.
			{serverVariables: {ready: () => true}} satisfies ChatRelay,
		];
		expect(mistakes).toHaveLength(6);
	});

	it("let a plugin offer only server variables, and then refuse any event", () => {
		const offer = {serverVariables: {nickname: () => "Main"}} satisfies ChatRelay;
		// @ts-expect-error An event needs its data declared.
		const undeclared = {events: {day_ended: {subscribe, template}}} satisfies ChatRelay;
		expect([offer, undeclared]).toHaveLength(2);
	});

	it("still ask for the data of an event that is not always offered", () => {
		const offer = {
			events: {
				session_ended: {
					subscribe: send => {
						// @ts-expect-error No data.
						void ((server: InstanceRecord) => send(server));
					},
					template,
				},
			},
		} satisfies ChatRelay<{session_ended?: Session}>;
		const none = {events: {}} satisfies ChatRelay<{session_ended?: Session}>;
		const maybe: Send<Session | undefined> = () => {};
		void ((server: InstanceRecord) => maybe(server));
		expect([offer, none]).toHaveLength(2);
	});
});
