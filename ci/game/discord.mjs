// Controller-only preload in the isolated test container. Keep the real relay, replace its network boundary.
import {DiscordBot} from "/consumer/node_modules/@phidias0303/chat_relay/dist/node/discord/index.js";

Object.assign(DiscordBot.prototype, {
	async connect() {
		process.on("message", async message => {
			if (message.command) {
				process.send({answer: await this.commands.use(message.command)});
			} else if (message === "disconnect") {
				this.connected = false;
				this.onGatewayLost();
			} else if (message === "hang up") {
				process.disconnect();
			} else if (this.connected) {
				await this.onMessage(message);
			}
		});
		return true;
	},
	async listen(wanted) {
		this.connected = wanted;
		if (wanted) { process.send({listening: true}); }
		return true;
	},
	inspector() {
		return async () => ({label: "Test", problems: [], place: {guildId: "123456789012345678"}});
	},
	async send(channelId, content) {
		process.send({channelId, content});
		return {sent: 1};
	},
});
