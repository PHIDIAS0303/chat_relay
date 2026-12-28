/// <reference types="vite/client" />

import type {WebPluginContext} from "@clusterio/web_ui";
import {LoggerContext} from "./LoggerContext.js";
import RelayPage from "./RelayPage.js";
import "./style.css";

// The plugin's part of the Clusterio dashboard: its own page, where all of its settings are
// entered. The config pages show only Load Plugin.
//
export default async function(context: WebPluginContext) {
	const {control, logger, plugin} = context;

	control.hooks.pages.attach(plugin.name, () => [
		{
			path: "/chat_relay",
			sidebarName: "Chat Relay",
			// The page shows what is in the controller config and in the instance configs.
			permission: account => account.hasAnyPermission("core.controller.get_config", "core.instance.get_config"),
			content: <LoggerContext.Provider value={logger}><RelayPage /></LoggerContext.Provider>,
		},
	]);
}
