import {Type} from "@sinclair/typebox";
import type {TemplateVariable} from "./types.js";

export const playerWire = {player: Type.String()};
export const presenceWire = {...playerWire, online: Type.Number(), action: Type.String()};

export const user: TemplateVariable<{player?: string}, "text"> = {
	kind: "text", description: "Player name", missing: "original",
	read: ({data}) => data.player || undefined,
};

export const online: TemplateVariable<{online?: number}, "number"> = {
	kind: "number", grouping: false, description: "Players online", missing: "original",
	read: ({data}) => data.online,
};

export const action: TemplateVariable<{action?: string}, "text"> = {
	kind: "text", description: "Player action", missing: "original", read: ({data}) => data.action || undefined,
};
