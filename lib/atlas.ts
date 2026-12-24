import {TokenBuckets} from "./buckets.js";
import type {MapPoint} from "./pings.js";

interface Source {
	instanceId: number;
	worldId: string;
	sentAt: number;
	point: MapPoint;
}

export type MapLoader = (channelId: string, allowed: () => Promise<boolean>) => Promise<Buffer | undefined>;

const LIMIT = 1024 * 1024;
// Discord's channel and role lookups can consume almost a second before rendering begins.
const BUDGET_MS = 2000;

/** Only the operator supplies network destinations and credentials. One explicit share per controller. */
export class AtlasClient {
	private readonly limits = new TokenBuckets(2, 0.5, () => {});
	private busy = 0;
	private nextWarning = 0;

	constructor(
		private readonly env: NodeJS.ProcessEnv,
		private readonly warn: (message: string) => void,
	) {}

	private share() {
		const env = this.env;
		const shareId = env.CHAT_RELAY_ATLAS_SHARE;
		const token = env.CHAT_RELAY_ATLAS_TOKEN;
		const endpoint = env.CHAT_RELAY_ATLAS_URL;
		const url = URL.parse(endpoint ?? "");
		if (!shareId || !token || !url || url.username || url.password
			|| (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))) { return; }
		const instance = env.CHAT_RELAY_ATLAS_INSTANCE;
		const channel = env.CHAT_RELAY_ATLAS_CHANNEL;
		const world = env.CHAT_RELAY_ATLAS_WORLD;
		if (!instance || !channel || !world) { return; }
		return {instance, channel, world, url, endpoint, token, shareId};
	}

	configuredFor(channelFor: (id: number) => string | null) {
		const share = this.share();
		if (!share) { return false; }
		const id = Number(share.instance);
		return Number.isSafeInteger(id) && String(id) === share.instance && channelFor(id) === share.channel;
	}

	forPing(source: Source, enabled: () => boolean): MapLoader | undefined {
		if (!enabled() || !Number.isFinite(source.sentAt) || Math.abs(Date.now() - source.sentAt) > 15000) { return; }
		const share = this.share();
		if (!share || source.worldId !== share.world || String(source.instanceId) !== share.instance) { return; }
		const {url, endpoint, token, shareId} = share;
		const env = this.env;
		return async (channelId, allowed) => {
			const current = () => enabled() && env.CHAT_RELAY_ATLAS_CHANNEL === channelId
				&& env.CHAT_RELAY_ATLAS_SHARE === shareId && env.CHAT_RELAY_ATLAS_WORLD === source.worldId
				&& env.CHAT_RELAY_ATLAS_INSTANCE === String(source.instanceId) && env.CHAT_RELAY_ATLAS_TOKEN === token
				&& env.CHAT_RELAY_ATLAS_URL === endpoint && Math.abs(Date.now() - source.sentAt) <= 15000;
			if (!current() || this.busy >= 2 || !this.limits.take(channelId)) { return; }
			this.busy += 1;
			const abort = new AbortController();
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				const timeout = new Promise<false>(resolve => {
					timer = setTimeout(() => { abort.abort(); resolve(false); }, BUDGET_MS);
				});
				if (!await Promise.race([allowed(), timeout]) || !current()) { return; }
				const {instanceId, worldId, sentAt, point} = source;
				const response = await fetch(url.href, {
					method: "POST", redirect: "error", signal: abort.signal,
					headers: {"Content-Type": "application/json", Authorization: `Bearer ${token}`},
					body: JSON.stringify({shareId, channelId, instanceId, worldId, sentAt, ...point}),
				});
				const h = response.headers;
				const size = Number(h.get("content-length"));
				if (response.status !== 200 || !response.body || h.get("content-type") !== "image/jpeg"
					|| h.has("content-encoding") || !(size >= 4 && size <= LIMIT)
					|| h.get("x-atlas-world") !== worldId || h.get("x-atlas-channel") !== channelId
					|| h.get("x-atlas-instance") !== String(instanceId) || h.get("x-atlas-share") !== shareId
					|| h.get("x-atlas-size") !== "512x512") { throw Error("Unavailable"); }
				const image = Buffer.alloc(size);
				let offset = 0;
				for await (const bytes of response.body) {
					image.set(bytes, offset);
					offset += bytes.length;
				}
				if (offset !== size || image.readUInt16BE() !== 0xffd8 || image.readUInt16BE(size - 2) !== 0xffd9) {
					throw Error("Invalid JPEG");
				}
				if (current() && !abort.signal.aborted) { return image; }
			} catch {
				if (Date.now() >= this.nextWarning) {
					this.nextWarning = Date.now() + 60000;
					this.warn("[Chat Relay] Atlas preview unavailable. Sending coordinates only.");
				}
			} finally {
				clearTimeout(timer);
				abort.abort();
				this.busy -= 1;
			}
		};
	}
}
