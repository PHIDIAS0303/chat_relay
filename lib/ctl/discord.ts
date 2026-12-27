import type {Ctl} from "@clusterio/ctl";
import {Command, CommandError, CommandTree} from "@clusterio/lib";
import {FindPeopleRequest, ListChannelsRequest, ListRolesRequest, ListServersRequest} from "../lookupMessages.js";
import {discordId, show, type Builder} from "./review.js";

export const discordCommands = new CommandTree({name: "discord", description: "Find Discord destinations and grants"});
function server(y: Builder) {
	y.positional("server", {type: "string", describe: "Discord server ID"});
}
function listed(ctl: Ctl, result: {listed: boolean}) {
	if (!result.listed) { throw new CommandError("Discord lookup unavailable. Check the bot connection and access."); }
	show(ctl, result);
}

discordCommands.add(new Command({
	definition: ["servers", "List Discord servers the bot has joined"],
	handler: async (_, ctl: Ctl) => listed(ctl, await ctl.send(new ListServersRequest())),
}));
discordCommands.add(new Command({
	definition: ["channels <server>", "List usable channels and threads on a Discord server", server],
	handler: async (args: {server: string}, ctl: Ctl) => {
		listed(ctl, await ctl.send(new ListChannelsRequest(discordId(args.server, "server"))));
	},
}));
discordCommands.add(new Command({
	definition: ["roles <server>", "List roles available for command grants", server],
	handler: async (args: {server: string}, ctl: Ctl) => {
		listed(ctl, await ctl.send(new ListRolesRequest(discordId(args.server, "server"))));
	},
}));
discordCommands.add(new Command({
	definition: ["people <server> <query>", "Find people for command grants", y => {
		server(y);
		y.positional("query", {type: "string", describe: "Username prefix or Discord user ID"});
	}],
	handler: async (args: {server: string, query: string}, ctl: Ctl) => {
		const query = args.query.trim();
		if (!query || query.length > 100) { throw new CommandError("Enter a username prefix or a Discord ID"); }
		listed(ctl, await ctl.send(new FindPeopleRequest(discordId(args.server, "server"), query)));
	},
}));
