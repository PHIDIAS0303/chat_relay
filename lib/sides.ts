/** The two channels that a message can go to. Plugins use the same words for their events. */
export const SIDES = ["chat", "maintenance"] as const;
export type Side = (typeof SIDES)[number];
export type Target = Side | "both";

/** What an admin reads for each side. */
export const SIDE_NAMES: Record<Side, string> = {chat: "Regular", maintenance: "Maintenance"};
