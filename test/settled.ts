// Some tests freeze every timer.
const realImmediate = setImmediate;

/** Give pending controller and mock REST callbacks time to run without advancing the test clock. */
export async function settled() {
	for (let turn = 0; turn < 20; turn++) { await new Promise(resolve => realImmediate(resolve)); }
}
