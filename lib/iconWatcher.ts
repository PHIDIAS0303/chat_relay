/** A new bot session takes priority over debounced exports and periodic checks. */
export function watchIcons(scan: () => Promise<void>, failed: () => void, signal: AbortSignal) {
	let timer: NodeJS.Timeout | undefined;
	let busy = false;
	let pending: number | undefined;
	function schedule(delay: number) {
		if (signal.aborted) { return; }
		clearTimeout(timer);
		timer = setTimeout(async () => {
			busy = true;
			pending = undefined;
			try { await scan(); } catch { failed(); }
			busy = false;
			schedule(pending ?? 240_000);
		}, delay);
		timer.unref();
	}
	signal.addEventListener("abort", () => clearTimeout(timer), {once: true});
	function request(delay: number) {
		if (pending !== undefined && pending <= delay) { return; }
		pending = delay;
		if (!busy) { schedule(delay); }
	}
	return {connected: () => request(0), changed: () => request(2000)};
}
