import {ApplicationFlags, ChannelType, PermissionFlagsBits, Routes} from "discord.js";
import {MockAgent, getGlobalDispatcher, setGlobalDispatcher} from "undici";
import {test, vi} from "vitest";
import {DISCORD_JS, type GatewayClient} from "../../discord/bot.js";
import {checkRequest} from "./apiCheck.js";

// A Discord for tests. discord.js runs for real: it builds each request, reads each answer and makes the errors. Only
// the network is replaced, by undici's own MockAgent. The gateway is a small fake, as discord.js has no mock for it.

const API = "/api/v10";

/** A request as it left discord.js. */
export interface DiscordRequest {
	readonly method: string;
	/** As `Routes` of discord.js writes it, such as `/users/%40me`. */
	readonly route: string;
	readonly query: string;
	readonly token: string;
	readonly body: unknown;
	/** The names of the attached files. */
	readonly files: readonly string[];
}

/** An answer with its status. Any other value is the JSON of a 200. */
export class Reply {
	constructor(readonly status: number, readonly json?: object, readonly headers: Record<string, string> = {}) {}
}
/** An error as Discord words it. https://discord.com/developers/docs/reference#error-messages */
export const refusal = (status: number, code: number, message: string) => new Reply(status, {code, message});
/** https://discord.com/developers/docs/topics/rate-limits#exceeding-a-rate-limit */
export const rateLimited = (seconds: number) => new Reply(
	429, {message: "You are being rate limited.", retry_after: seconds, global: false},
	{
		"retry-after": String(seconds), "x-ratelimit-limit": "1", "x-ratelimit-remaining": "0",
		"x-ratelimit-reset-after": String(seconds), "x-ratelimit-scope": "user",
	},
);

/** A reply, the JSON of one, an Error for a broken connection, or a function that returns one of these. */
type Answer = object | ((request: DiscordRequest) => object);

/** A gateway that reaches nothing. What discord.js would say is said with `emit`. */
export class FakeGateway implements GatewayClient {
	readonly listeners = new Map<string, (arg?: unknown) => void>();
	loggedInWith: string | null = null;
	destroyed = false;

	constructor(readonly readsMessages: boolean, private readonly loginError?: Error) {}

	on(event: string, listener: (arg: never) => void): this {
		this.listeners.set(event, listener as (arg?: unknown) => void);
		return this;
	}

	async login(token: string): Promise<void> {
		if (this.loginError) { throw this.loginError; }
		this.loggedInWith = token;
	}

	async destroy(): Promise<void> {
		this.destroyed = true;
	}

	emit(event: string, arg?: unknown): void {
		this.listeners.get(event)?.(arg);
	}
}

interface Sent {
	origin: string;
	path: string;
	method: string;
	headers?: object;
	body?: unknown;
}

function readBody(body: unknown): Pick<DiscordRequest, "body" | "files"> {
	if (body instanceof FormData) {
		const files = [...body.values()].flatMap(value => (typeof value === "string" ? [] : [value.name]));
		return {body: JSON.parse(String(body.get("payload_json"))), files};
	}
	return {body: typeof body === "string" ? JSON.parse(body) : undefined, files: []};
}

function respond(answer: object) {
	const {status, json, headers} = answer instanceof Reply ? answer : new Reply(200, answer);
	return {
		statusCode: status, data: json ? JSON.stringify(json) : "",
		responseOptions: {headers: {...json && {"content-type": "application/json"}, ...headers}},
	};
}

/** Every request has to be planned with `answer`. `close` fails the test for each one that was not, or was wrong. */
export class FakeDiscord {
	/** Every request that arrived, in order. */
	readonly requests: DiscordRequest[] = [];
	/** Every gateway that was opened, in order. */
	readonly gateways: FakeGateway[] = [];
	/** The text of every message that a channel of `addServer` took, in order. */
	readonly messages: {readonly channel: string, readonly text: unknown}[] = [];
	/** One per gateway that is opened, in order: the login of that one fails with it. */
	readonly loginErrors: Error[] = [];
	private readonly problems: string[] = [];
	private closed = false;
	private readonly answers = new Map<string, {next: Answer[], always?: Answer}>();
	private readonly agent = new MockAgent();
	private readonly before = getGlobalDispatcher();
	private readonly gateway = vi.spyOn(DISCORD_JS, "gateway").mockImplementation(readsMessages => {
		const opened = new FakeGateway(readsMessages, this.loginErrors.shift());
		this.gateways.push(opened);
		return opened;
	});

	constructor() {
		this.agent.disableNetConnect();
		this.agent.get(/./).intercept({path: () => true, method: () => true})
			.reply(sent => {
				const answer = this.receive(sent as Sent);
				if (answer instanceof Error) { throw answer; }
				return answer;
			}).persist();
		// discord.js uses the global one unless it is given another.
		setGlobalDispatcher(this.agent);
	}

	/** Answer each request like this from now on. */
	answer(method: string, route: string, answer: Answer): void {
		this.planned(method, route).always = answer;
	}

	/** Answer only the next request like this. */
	answerOnce(method: string, route: string, answer: Answer): void {
		this.planned(method, route).next.push(answer);
	}

	/** Take any token as that of one bot, which has the Message Content intent unless other flags are given. */
	addBot(flags: number = ApplicationFlags.GatewayMessageContent): void {
		this.answer("GET", Routes.user("@me"), {id: "42", username: "Relay", avatar: "a1b2"});
		this.answer("GET", "/applications/@me", {flags});
	}

	/** A server with these channels, in which the bot of `addBot` may read, write and post embeds and files. */
	addServer(id: string, name: string, channels: readonly string[]): void {
		const {ViewChannel, SendMessages, EmbedLinks, AttachFiles} = PermissionFlagsBits;
		const permissions = String(ViewChannel | SendMessages | EmbedLinks | AttachFiles);
		this.answer("GET", Routes.guild(id), {id, name, icon: null, owner_id: "1", roles: [{id, permissions}]});
		this.answer("GET", Routes.guildMember(id, "42"), {roles: []});
		for (const channel of channels) {
			this.answer("GET", Routes.channel(channel), {
				id: channel, guild_id: id, type: ChannelType.GuildText, name: "chat", permission_overwrites: [],
			});
			this.answer("POST", Routes.channelMessages(channel), ({body}) => {
				this.messages.push({channel, text: (body as {content?: unknown}).content});
				return {id: String(this.messages.length), channel_id: channel};
			});
		}
	}

	/** The routes that were asked with this method, in order. */
	routes(method: string): string[] {
		return this.requests.filter(request => request.method === method).map(({route}) => route);
	}

	/** Give the network back, and fail for each request that Discord would not have taken. Again, it does nothing. */
	async close(): Promise<void> {
		if (this.closed) { return; }
		this.closed = true;
		setGlobalDispatcher(this.before);
		this.gateway.mockRestore();
		await this.agent.close();
		// The code under test may have caught what it was answered, so this is where the test learns of it.
		if (this.problems.length) { throw new Error(`Wrong requests to Discord:\n${this.problems.join("\n")}`); }
	}

	private planned(method: string, route: string) {
		const key = `${method} ${route}`;
		const planned = this.answers.get(key) ?? {next: []};
		this.answers.set(key, planned);
		return planned;
	}

	/** Only a planned Error may break the connection. One from the stand-in itself or from an answer is a mistake. */
	private receive(sent: Sent) {
		try {
			const answer = this.answerTo(sent);
			return answer instanceof Error ? answer : respond(answer);
		} catch {
			// A malformed URL or body can be quoted in a parser's error message.
			this.problems.push(`${sent.method}: Could not read the request or encode its answer`);
			return new Error("Could not handle the request");
		}
	}

	private answerTo({origin, path, method, headers, body}: Sent): object {
		const address = new URL(path, origin);
		const known = origin === "https://discord.com" && path.startsWith(`${API}/`);
		if (known) { address.pathname = address.pathname.slice(API.length); }
		const {authorization = ""} = Object.fromEntries(new Headers({...headers}));
		const request: DiscordRequest = {
			method, route: address.pathname, query: address.search.slice(1),
			token: authorization.replace(/^Bot /, ""), ...readBody(body),
		};
		this.requests.push(request);

		const {template, problems} = known ? checkRequest(method, address, request.body)
			: {template: "unknown address", problems: ["Unexpected network request"]};
		const what = `${method} ${template}`;
		const planned = known ? this.answers.get(`${method} ${request.route}`) : undefined;
		const answer = planned?.next.shift() ?? planned?.always;
		if (!answer) { problems.push("The test plans no answer for it"); }
		this.problems.push(...problems.map(problem => `${what}: ${problem}`));
		if (!answer) { return new Error(`Not planned: ${what}`); }
		if (problems.length) { return refusal(400, 50035, "Invalid Form Body"); }
		if (typeof answer !== "function") { return answer; }
		try {
			return (answer as (sent: DiscordRequest) => object)(request);
		} catch (err) {
			this.problems.push(`${what}: The answer failed: ${String(err)}`);
			return new Error("The answer failed");
		}
	}
}

/** A test with a fresh `discord`. It is closed after the test, which fails for each wrong request. */
export const discordTest = test.extend("discord", ({}, {onCleanup}) => {
	const discord = new FakeDiscord();
	onCleanup(() => discord.close());
	return discord;
});
