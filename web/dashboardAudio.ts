/** The demo's short switch sounds. Build the two waveforms once, on the first audible interaction. */
function makeEffect(context: AudioContext, kind: "key" | "click") {
	const rate = 48000;
	const length = Math.round(rate * 0.071);
	const release = Math.round(rate * 0.057);
	const buffer = context.createBuffer(1, kind === "key" ? length : length + release, rate);
	const samples = buffer.getChannelData(0);

	// A short noise burst and two damped tones. The mouse has a sharper attack and a softer release.
	function tap(offset: number, level: number, pitch: number, soft: boolean) {
		const low = (soft ? 570 : 1570) * pitch;
		const high = (soft ? 1103 : 2463) * pitch;
		let previous = 0;
		let filtered = 0;
		for (let i = 0; i < length; i++) {
			const time = i / rate;
			const noise = 2 * Math.random() - 1;
			filtered += 0.26 * (noise - filtered);
			const tick = soft ? filtered : 0.62 * filtered + 0.38 * (noise - previous);
			const phase = 2 * Math.PI * time;
			const ring = Math.sin(phase * low) * 0.41 + Math.sin(phase * high) * 0.2;
			const wave = tick * 1.65 * Math.exp(-time * 320) + ring * Math.exp(-time * (soft ? 136 : 205));
			samples[offset + i] += level * wave * (1 - Math.exp(-time * 6900));
			previous = noise;
		}
	}

	if (kind === "key") {
		tap(0, 0.08, 0.84, true);
	} else {
		tap(0, 0.19, 1, false);
		tap(release, 0.09, 0.81, true);
	}
	// Keep the shape of the demo effects, about 14 dB quieter for everyday use.
	const volume = 0.2;
	for (let i = 0; i < samples.length; i++) { samples[i] = volume * Math.tanh(samples[i]); }
	return buffer;
}

export class DashboardAudio {
	private readonly context = new AudioContext();
	private readonly key = makeEffect(this.context, "key");
	private readonly click = makeEffect(this.context, "click");

	async play(kind: "key" | "click") {
		if (this.context.state === "suspended") { await this.context.resume(); }
		if (this.context.state !== "running") { return; }
		const source = this.context.createBufferSource();
		source.buffer = this[kind];
		// Vary the pitch slightly so a run of keystrokes doesn't sound mechanical.
		const variation = kind === "key" ? 0.18 : 0.08;
		source.playbackRate.value = 1 + (Math.random() * 2 - 1) * variation;
		source.connect(this.context.destination);
		source.start();
	}

	close() {
		void this.context.close().catch(() => {});
	}
}
