import {vi} from "vitest";
import {artwork} from "./lib/graphicsFixture.js";

// Stands for lib/exportedIcons.js in tests of the controller, which finds a published catalog for pack 42 this way.
const actual = await vi.importActual<typeof import("../lib/exportedIcons.js")>("../lib/exportedIcons.js");

export const files = {directory: ""};
export const exportedIconLookup: typeof actual.exportedIconLookup = (...[, , warn]) => (
	actual.exportedIconLookup(files.directory, artwork(), warn)
);
