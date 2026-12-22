import {vi} from "vitest";
import type {BotLogger} from "../discord/index.js";

export function mockLogger() {
	return {verbose: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn()} satisfies BotLogger;
}
