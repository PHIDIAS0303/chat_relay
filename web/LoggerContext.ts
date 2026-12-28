import {createContext, useContext} from "react";
import type {WebPluginContext} from "@clusterio/web_ui";

type Logger = Pick<WebPluginContext["logger"], "error">;

/** The logger that Clusterio gives the plugin. It writes to the browser's console. */
export const LoggerContext = createContext<Logger | null>(null);

export function useLogger(): Logger {
	const logger = useContext(LoggerContext);
	if (!logger) { throw new Error("The page needs a LoggerContext around it"); }
	return logger;
}
