/** Coalesce export bursts. At most one pass and one follow-up can be outstanding. */
export function watchIcons(scan: () => Promise<void>, failed: () => void, signal: AbortSignal) {
	let timer: NodeJS.Timeout | undefined;
	let busy = false;
	let pending = false;
	function schedule(delay: number) {
		if (signal.aborted) { return; }
		clearTimeout(timer);
		timer = setTimeout(async () => {
			busy = true;
			pending = false;
			try { await scan(); } catch { failed(); }
			busy = false;
			schedule(pending ? 2000 : 240_000);
		}, delay);
		timer.unref();
	}
	signal.addEventListener("abort", () => clearTimeout(timer), {once: true});
	const changed = () => {
		if (pending) { return; }
		pending = true;
		if (!busy) { schedule(2000); }
	};
	changed();
	return changed;
}
