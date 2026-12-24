import {expect, it, vi} from "vitest";
import {Backlog} from "../../lib/backlog.js";

it("drops work beyond the limit, says so once, and takes work again after some is done", async () => {
	const onFull = vi.fn();
	const backlog = new Backlog<string>(2, onFull);
	const done: string[] = [];
	const open: (() => void)[] = [];
	const add = (key: string, name: string) => backlog.run(key, () => (
		new Promise(resolve => { open.push(() => { done.push(name); resolve(); }); })
	));
	const first = add("chat", "one");
	void add("chat", "two");
	await add("chat", "dropped");
	await add("chat", "dropped too");
	void add("other", "elsewhere");
	expect(onFull.mock.calls).toEqual([["chat"]]);

	open[0]();
	await first;
	void add("chat", "three");
	for (const finish of open.slice(1)) { finish(); }
	expect(done).toEqual(["one", "two", "elsewhere", "three"]);

	await vi.waitFor(async () => {
		for (const name of ["four", "five", "dropped again"]) { void add("chat", name); }
		expect(onFull).toHaveBeenCalledTimes(2);
	});
});

it("frees the place of work that failed", async () => {
	const backlog = new Backlog<string>(1, () => {});
	await expect(backlog.run("chat", async () => { throw new Error("offline"); })).rejects.toThrow("offline");
	const work = vi.fn(async () => {});
	await backlog.run("chat", work);
	expect(work).toHaveBeenCalledOnce();
});
