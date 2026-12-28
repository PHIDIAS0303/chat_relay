import {afterEach, beforeEach, vi} from "vitest";
import type {ChannelAccess, SendOutcome} from "../../discord/index.js";
import {BotStatus, mapNotices, type NotificationCard} from "../../index.js";
import type {ChannelId, InstanceView} from "../../lib/channels.js";
import {Relay, type Cluster, type RelayBot, type RelayConfig} from "../../relay.js";
import {mockLogger} from "../logger.js";

export const DEFAULT = "111111111111111111";
export const OTHER = "222222222222222222";

export const CONNECTED = new BotStatus("connected", "FactoBot", true, "445403843602153475");
export const NO_INTENT = new BotStatus("connected", "FactoBot", false, "445403843602153475");
export const UNREACHABLE = new BotStatus("unreachable", null, null);
export const REFUSED = new BotStatus("refused", null, null);

/** A bot that reaches nothing. What Discord would answer is set on it. */
export class FakeBot implements RelayBot {
	status = CONNECTED;
	/** What `connect` returns, one per call. The last one stays. */
	connects: boolean[] = [true];
	/** What `listen` returns, one per call. The last one stays. */
	listens: (boolean | Error)[] = [true];
	intentChanged = false;
	outcome: SendOutcome = {sent: 1};
	access: ChannelAccess = {label: "#chat in Factory", problems: []};
	servers = new Map<string, string>();

	readonly calls: string[] = [];
	readonly sent: {channelId: string, message: string}[] = [];
	readonly inspected: string[] = [];

	private next<T>(answers: T[]): T {
		return answers.length > 1 ? answers.shift()! : answers[0]!;
	}

	markConnecting(): void {
		this.calls.push("markConnecting");
	}

	async connect(token: string | undefined): Promise<boolean> {
		this.calls.push(`connect ${token ?? "-"}`);
		return this.next(this.connects);
	}

	async refreshIntent(): Promise<boolean> {
		return this.intentChanged;
	}

	async listen(chat: boolean, commands: boolean): Promise<boolean> {
		this.calls.push(`listen ${chat}${commands ? " with commands" : ""}`);
		const answer = this.next(this.listens);
		if (answer instanceof Error) { throw answer; }
		return answer;
	}

	async send(
		channelId: ChannelId, message: string, _card?: NotificationCard, _current?: () => boolean,
	): Promise<SendOutcome> {
		this.sent.push({channelId, message});
		return this.outcome;
	}

	inspector() {
		return async (channelId: ChannelId) => {
			this.inspected.push(channelId);
			const guildId = this.servers.get(channelId);
			if (guildId) {
				const place = {guildId, guildName: "Factory", guildIcon: null, channelName: "chat"};
				return {...this.access, place};
			}
			return this.access;
		};
	}

	async close(): Promise<void> {
		this.calls.push("close");
	}

	count(call: string): number {
		return this.calls.filter(made => made === call).length;
	}
}

export const instance = (id: number, name: string, channel: unknown = "", running = true): InstanceView => ({
	id, name, channel, running,
});

export const notices = mapNotices(item => item.enabled);

export function setup(instances: InstanceView[] = [instance(1, "Nauvis")], config: Partial<RelayConfig> = {}) {
	const bot = new FakeBot();
	const world = {
		instances,
		config: {
			token: "token-one",
			pingMode: "map-preview",
			defaultChannel: DEFAULT,
			maintenance: null,
			template: "[{instance_name}] {content}",
			invite: "",
			notices,
			...config,
		} satisfies RelayConfig as RelayConfig,
		printed: [] as {instanceId: number, authorName: string, message: string}[],
		printError: null as Error | null,
	};
	const cluster: Cluster = {
		config: () => world.config,
		refreshIcons: vi.fn(),
		refreshServerIcons: vi.fn(),
		itemNames: async () => new Map(),
		emoji: () => undefined,
		instances: () => world.instances,
		print: async (instanceId, authorName, message) => {
			if (world.printError) { throw world.printError; }
			world.printed.push({instanceId, authorName, message});
		},
	};
	const logger = mockLogger();
	const relay = new Relay(bot, cluster, logger);
	const logged = (level: "verbose" | "warn" | "error") => logger[level].mock.calls.map(([text]) => String(text));

	return {bot, world, cluster, relay, logger, logged};
}

/** Let everything that is queued run. */
export const settle = () => vi.advanceTimersByTimeAsync(0);

/** The notices of a game that start in regular chat. */
export const gameNotices = ["DEATH", "ACHIEVEMENT", "ROCKET", "RESEARCH"] as const;

/** Give each test a clock that stands still until the test moves it. */
export function fakeClock() {
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => { vi.useRealTimers(); });
}
