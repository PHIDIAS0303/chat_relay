// FROZEN once a release has `chatRelay`. The public types of that release. Never edit this file to make a test pass.
import type { InstanceRecord } from "@clusterio/controller";
/** Return this as `chatRelay` from your controller plugin. Every part is optional. */
export interface ChatRelay {
    /** What your plugin can announce, by name. */
    events?: Record<string, EventDefinition>;
    /**
     * Facts about a server that every template can use, by name. An admin writes `{your_plugin.name}`. Each function
     * gets the server's instance record.
     */
    variables?: Record<string, (instance: Instance) => Shown>;
}
/** One event. `Data` is what you pass to `send`. */
export interface EventDefinition<Data = any> {
    /** Setup that runs once, when Chat Relay finds your plugin. Keep the `send` it gives you for later. */
    trigger: (send: Send<Data>) => unknown;
    /** The default wording, such as `{player} built {built}`. A name in braces is a field of your data. */
    template: string;
    /** Calculated values, by name. Each function gets your data. */
    variables?: Record<string, (data: Data) => Shown>;
    /** The name in the dashboard. Without it, `session_ended` becomes "Session ended". */
    label?: string;
    /** One line of help above the preview. */
    description?: string;
    /** One object like your data, for the preview. Without it, the preview shows each variable's name. */
    example?: Data;
    /** What applies until an admin chooses. Without it, the event starts off, set to regular chat. */
    defaults?: EventDefaults;
}
/** The choices an event starts with. What an admin saves always wins. */
export interface EventDefaults {
    /** Whether the event starts on. Without it, the event starts off. */
    enabled?: boolean;
    /**
     * Where it goes. Without it, the regular chat channel only. An event for `maintenance` alone stays off until the
     * admin has turned on separate maintenance channels, so it never starts in public chat.
     */
    channel?: "chat" | "maintenance" | "both";
}
/**
 * Call this each time the event happens, with the server's own record from `controller.instances`, not a copy or its
 * ID. It returns nothing, never throws and never makes you wait.
 */
export type Send<Data = any> = (instance: Instance, data?: Data) => void;
/** Text or a number, right away. Nothing becomes a blank. */
export type Shown = string | number | null | undefined;
/** The record of a server from `controller.instances`. */
export type Instance = Readonly<InstanceRecord>;
