import assert from "node:assert/strict";

// Hold one request after the page's final read. Keep later frames in wire order, including heartbeats.
// If the competing save fails, never forward the held write. The caller closes the context on failure.
export function requestGate() {
	let pending;
	return {
		send(label, forward) {
			if (pending && (pending.queue.length || pending.label === label)) {
				pending.queue.push(forward);
				pending.resolve();
			} else {
				forward();
			}
		},
		async interleave(label, submit, whileHeld, timeout = 10000) {
			assert(!pending && label, "Expected one named request at a time");
			const {promise, resolve, reject} = Promise.withResolvers();
			pending = {label, resolve, queue: []};
			const timer = setTimeout(() => reject(new Error(`No ${label} request to hold`)), timeout);
			try {
				await Promise.all([promise, submit()]);
			} finally {
				clearTimeout(timer);
			}
			await whileHeld();
			const {queue} = pending;
			pending = undefined;
			for (const forward of queue) { forward(); }
		},
	};
}

async function openTab(context, url, {classify, ready}) {
	const page = await context.newPage();
	const gate = requestGate();
	const writes = [];
	const pending = new Map();
	let connection;
	let failed = false;
	page.on("pageerror", () => { failed = true; });
	await page.routeWebSocket(/.*/, socket => {
		if (socket.url() !== `ws://${url.host}/api/socket` || connection !== undefined || failed) {
			failed = true;
			return socket.close();
		}
		const server = socket.connectToServer();
		socket.onMessage(raw => {
			const frame = JSON.parse(raw);
			let label;
			if (frame.type === "request") {
				try {
					label = classify(frame);
				} catch {
					failed = true;
					return socket.close();
				}
				if (label) {
					const entry = {label, result: "pending"};
					writes.push(entry);
					pending.set(frame.src[2], entry);
				}
			}
			gate.send(label, () => server.send(raw));
		});
		server.onMessage(raw => {
			const frame = JSON.parse(raw);
			if (frame.type === "ready") { connection = frame.data.src[1]; }
			if (frame.type === "response" || frame.type === "responseError") {
				const id = frame.dst[2];
				const entry = pending.get(id);
				if (entry) {
					entry.result = frame.type;
					pending.delete(id);
				}
			}
			socket.send(raw);
		});
	});
	await page.goto(url.href);
	await ready(page);
	assert(Number.isInteger(connection), "Missing Clusterio control connection");
	return {
		page, connection, writes, interleave: gate.interleave,
		check() { assert(!failed && !pending.size, "Page error, unexpected socket, blocked or unanswered request"); },
	};
}

// Each plugin supplies its path, UI readiness check and request classifier. Never retain raw traffic.
export async function withTwoTabs(browser, {origin, token}, adapter, run) {
	const url = new URL(adapter.path, origin);
	assert(url.origin === origin && url.protocol === "http:" && url.hostname === "127.0.0.1");
	const context = await browser.newContext({
		serviceWorkers: "block",
		storageState: {cookies: [], origins: [{origin, localStorage: [{name: "controller_token", value: token}]}]},
	});
	try {
		await context.route("**/*", route => {
			const request = route.request();
			if (new URL(request.url()).origin !== origin || request.method() !== "GET") { return route.abort(); }
			return route.continue();
		});
		const a = await openTab(context, url, adapter);
		const b = await openTab(context, url, adapter);
		assert.notEqual(a.connection, b.connection, "The two tabs must have independent control connections");
		await run(a, b);
		a.check();
		b.check();
	} finally {
		await context.close();
	}
}
