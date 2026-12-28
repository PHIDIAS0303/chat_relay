import {
	DeleteOutlined, DownOutlined, KeyOutlined, PlusOutlined, ReloadOutlined, RobotOutlined,
} from "@ant-design/icons";
import {Avatar, Button, Dropdown, Input, Space, Spin, Typography, type MenuProps} from "antd";
import {ImageStatus} from "./ImageExport.js";
import {ALL_SERVERS, useLookups} from "./DiscordLookupContext.js";
import {useLookup} from "./SelectById.js";
import {botAvatarUrl, botView, cleanTokenInput, type BotStatus, type ImageExport} from "../index.js";
import {botInviteUrl} from "../lib/invites.js";

const {Text} = Typography;
const TOKEN_PAGE = "https://discord.com/developers/applications";

/** Why no bot is connected, in a few words, beside the token field. */
function BotLine({bot}: {bot: BotStatus | null}) {
	switch (bot?.state) {
		case "connecting":
			return <Space size={6}><Spin size="small" /><Text type="secondary">Connecting</Text></Space>;
		case "no_token":
			return <Text type="secondary">No token stored</Text>;
		case "refused":
			return <Text type="danger">Discord refused the token</Text>;
		case "unreachable":
			return <Text type="warning">Discord could not be reached</Text>;
		default:
			return null;
	}
}

function BotWarning({bot, onRecheck}: {bot: BotStatus, onRecheck: () => void}) {
	if (bot.readsMessages === false) {
		return <Text type="warning">
			To receive Discord messages in game, enable Message Content Intent on the Bot page in the Discord
			Developer Portal, then <Button type="link" size="small" className="cr-inline-link"
				onClick={onRecheck}>check again</Button>.
		</Text>;
	}
	if (bot.inbound === "down") {
		return <Text type="warning">
			Nothing from Discord reaches the game. The bot will reconnect automatically.{" "}
			<Button type="link" size="small" className="cr-inline-link" onClick={onRecheck}>Check again</Button>
		</Text>;
	}
	return null;
}

export interface BotRowProps {
	images?: ImageExport | null;
	bot: BotStatus | null;
	/** Whether the controller has said how the bot stands, or the question is over without an answer. */
	answered: boolean;
	/** The controller was asked how the bot stands, and the question failed. */
	failed: boolean;
	/** Whether a new token was asked for. */
	rotating: boolean;
	/** The token that is typed. */
	token: string | null;
	mayWrite: boolean;
	onToken: (token: string | null) => void;
	onRotate: (rotating: boolean) => void;
	/** Ask the controller again how the bot stands. */
	onRecheck: () => void;
}

function TokenField({bot, rotating, token, mayWrite, onToken, onRotate}: BotRowProps) {
	const connected = bot?.state === "connected";
	const cancel = () => {
		onToken(null);
		onRotate(false);
	};

	return <>
		<div className="cr-token">
			<Input.Password
				aria-label="Bot token"
				autoComplete="new-password"
				autoFocus={rotating}
				value={token ?? ""}
				status={bot?.state === "refused" && token === null ? "error" : undefined}
				placeholder={connected ? "Paste a new bot token" : "Paste your bot token"}
				disabled={!mayWrite}
				onChange={event => onToken(cleanTokenInput(event.target.value) || null)}
			/>
			{(connected || rotating) && <Button onClick={cancel}>Cancel</Button>}
		</div>
		{!connected && !rotating && <BotLine bot={bot} />}
		<p className="cr-muted">Get a token from the Bot page in the{" "}
			<a href={TOKEN_PAGE} target="_blank" rel="noreferrer">Discord Developer Portal</a>.
		</p>
	</>;
}

function inviteFor(bot: BotStatus | null) {
	return botInviteUrl(bot?.userId, import.meta.env.VITE_CHAT_RELAY_INVITE_GUILD_ID);
}

function FirstServerHint() {
	const list = useLookup(useLookups().servers, ALL_SERVERS);
	if (list?.state !== "answered" || !list.result.listed || list.result.servers.length) { return null; }
	return <p className="cr-muted" role="status">
		Use <strong>Manage bot → Invite bot</strong> to add this bot to a Discord server.
		Then choose <strong>Refresh</strong>.
	</p>;
}

export function BotActions({bot, answered, onRecheck, onRotate, onToken, mayWrite, token, rotating}: BotRowProps) {
	const invite = inviteFor(bot);
	const items: MenuProps["items"] = [];
	if (bot) {
		items.push({key: "refresh", label: "Refresh", icon: <ReloadOutlined />, onClick: onRecheck});
	}
	if (invite) {
		items.push({key: "invite", icon: <PlusOutlined />,
			label: <a href={invite} target="_blank" rel="noreferrer">Invite bot</a>});
	}
	if (answered && mayWrite && !rotating && token === null && bot?.state !== "no_token") {
		if (items.length) { items.push({type: "divider"}); }
		if (bot?.state === "connected") {
			items.push({key: "rotate", icon: <KeyOutlined />, label: "Rotate token", onClick: () => onRotate(true)});
		}
		items.push({key: "remove", icon: <DeleteOutlined />, label: "Remove token", danger: true,
			onClick: () => onToken("")});
	}
	if (!items.length) { return null; }
	return <Dropdown menu={{items}} trigger={["click"]} placement="bottomRight">
		<Button loading={!answered}>Manage bot <DownOutlined /></Button>
	</Dropdown>;
}

export function BotRow(props: BotRowProps) {
	const {bot, answered, failed, rotating, token, mayWrite, onToken, onRotate, onRecheck} = props;
	// The stored token is never read. Null cancels the edit and an explicit empty string clears it on save.
	if (token === "") {
		return <section className="cr-panel">
			<h3><RobotOutlined />Discord bot</h3>
			<div className="cr-between">
				<Text type="warning">Saving will remove the token and disconnect the bot.</Text>
				<Button onClick={() => onToken(null)}>Undo removal</Button>
			</div>
		</section>;
	}
	// Keep the last known identity visible during a manual refresh.
	const view = botView({answered: answered || bot !== null, bot, failed, replacing: rotating || token !== null});
	const connected = bot?.state === "connected";

	return <section className="cr-panel">
		<h3><RobotOutlined />Discord bot</h3>
		{view === "bot" && <div className="cr-identity">
			<Avatar size={40} src={botAvatarUrl(bot)} icon={<RobotOutlined />} alt="" />
			<div>
				<strong>{bot?.name}</strong>
				<div className="cr-status">
					<div className="cr-connected"><span />Connected</div>
					<ImageStatus images={props.images} />
				</div>
			</div>
		</div>}
		{view === "nothing" && <Spin size="small" />}
		{view === "connecting" && <BotLine bot={bot} />}
		{view === "unknown" && <Space wrap>
			<Text type="warning">Couldn’t check bot status.</Text>
			<Button size="small" onClick={onRecheck}>Try again</Button>
			{mayWrite && <Button size="small" onClick={() => onRotate(true)}>Enter token</Button>}
		</Space>}
		{view === "field" && <TokenField {...props} />}
		{view === "bot" && answered && inviteFor(bot) && <FirstServerHint />}
		{connected && <BotWarning bot={bot} onRecheck={onRecheck} />}
	</section>;
}
