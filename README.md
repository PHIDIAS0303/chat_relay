<div align="center">
	<br/>
	<p>
		<a href="https://github.com/PHIDIAS0303/chat_relay"><img src="./docs/images/chat-relay.png" width="11%" alt="" /></a>
        &nbsp;&nbsp;
		<a href="https://github.com/PHIDIAS0303/chat_relay"><img src="./logo.svg" width="57%" alt="Chat Relay" /></a>
	</p>
	<br/>
	<p>
		<a href="https://discord.aperx.org"><img src="https://img.shields.io/badge/join_us-on_discord-5865F2?logo=discord&logoColor=white" alt="Discord server" /></a>
		<a href="https://www.npmjs.com/package/@phidias0303/chat_relay"><img src="https://img.shields.io/npm/v/@phidias0303/chat_relay.svg?label=Release&maxAge=3600" alt="Release" /></a>
		<a href="https://www.npmjs.com/package/@phidias0303/chat_relay"><img src="https://img.shields.io/npm/dt/@phidias0303/chat_relay.svg?label=Downloads&maxAge=3600" alt="Downloads" /></a>
    </p>
    <p>
		<a href="https://github.com/PHIDIAS0303/chat_relay/commits/main"><img src="https://img.shields.io/github/last-commit/PHIDIAS0303/chat_relay.svg?logo=github&logoColor=ffffff" alt="Last commit." /></a>
		<a href="https://github.com/PHIDIAS0303/chat_relay/actions"><img src="https://github.com/PHIDIAS0303/chat_relay/actions/workflows/ci.yml/badge.svg" alt="Tests status" /></a>
		<a href="https://app.codecov.io/gh/PHIDIAS0303/chat_relay"><img src="https://codecov.io/gh/PHIDIAS0303/chat_relay/branch/main/graph/badge.svg?precision=2" alt="Unit test coverage" /></a>
	</p>
</div>

Chat Relay is a [Clusterio](https://github.com/clusterio/clusterio) plugin for two-way chat between Factorio and Discord.
Share one Discord channel across the cluster or choose a separate channel for each instance.

[User guides](docs/README.md#user-guides) · [Plugin development](docs/README.md#plugin-development) · [Maintainer documentation](docs/README.md#maintainer-documentation)

Upgrading from 1.x
------------------------

Update the controller and all hosts together. Replace `chat_relay.discord_channel_mapping` with the default and per-instance channel settings below. To keep timestamps, replace `chat_relay.datetime_on_message` with `{datetime}` in the message template. See the [template guide](docs/message-template.md) for examples.

Overview
------------------------

<p align="center">
  <img src="./docs/images/web-dashboard.png" alt="Chat Relay dashboard showing the bot, Discord channel routing, player chat and notification settings">
</p>

Channels
------------------------

| Setting | Where | Effect |
|---|---|---|
| `chat_relay.default_channel_id` | Controller config | Channel for every instance without its own. |
| `chat_relay.channel_id` | Instance config | Channel for that instance. `off` relays nothing for it. |

- A value that is not a channel ID relays nothing. The instance does not fall back to the default.
- Both channel pickers include accessible active threads under their parent channel. The bot needs **Send Messages in Threads**. You can also paste a channel or thread ID.
- Hover over a picker and use the × inside it, or focus the closed picker and press Delete. Clearing a channel removes only that assignment. Clearing an instance override restores inheritance. The row reset clears the whole row.

### Choose a chat direction

In **Settings → Player chat**, the buttons select where messages **start**. The blue arrow points from Factorio
to Discord. The yellow arrow points back to Factorio. The direction applies to the whole cluster.

| Starting from **Two-way chat** (the default) | Result |
|---|---|
| Select **Factorio** | Factorio chat and `/shout` go to Discord. Discord replies stay in Discord. |
| Select **Discord** | Messages from the regular channel go to every running instance using it. Game chat stays in Factorio. |
| Select the arrows in the middle | **Chat off** stops player chat in both directions. Enabled notifications continue. |

From one-way chat, select the other side to restore both directions or the active side to turn chat off.
The center button restores **Two-way chat** from any other state. Choose **Apply** to review, then **Confirm save**.

Chat lines
------------------------

See [Discord Web examples and the integration checklist](docs/discord-visual-review.md) for inline emojis and optional Atlas maps.

- Player chat cannot apply Discord formatting, mask links or ping anyone. A link still works, unless its address has one of ``* [ ] | \ ` < >`` in it: from there on it is shown as text.
- Item links in chat and `/shout` use the same base icon for every quality. For example,
  `[item=processing-unit,quality=legendary]` shows the processing unit icon and **Processing unit**.
  If the icon is unverified or the line would exceed Discord’s message limit, the name appears
  alone. Entity, virtual signal and fluid links also use [verified base icons](docs/item-icons.md#chat-links).
  Map previews can accompany these links.
  Check catalog artwork and Discord capacity with [icons doctor](docs/cli.md#icons-doctor)
  or, when Asset Library is enabled, **Chat Relay → Emojis**. [Syncing selected icons](docs/item-icons.md#sync-selected-icons)
  adds emojis to the Discord app or a selected server. Switching tabs keeps
  the job running. Return to **Emojis** to check progress or stop before the next upload.
  The optional [Asset Library](docs/item-icons.md#optional-clusterio-asset-library), a Clusterio plugin,
  supplies new icons and notification artwork.
- In **Emojis**, filter by **Planets & locations**. A verified location replaces the pin for a named GPS surface and
  appears beside explicit links such as `[planet=nauvis]` and `[space-location=gleba]`.
  Unknown surfaces keep the pin. The relay never infers a planet from the instance name.
- **Templates → Player chat → Pings** controls how Factorio GPS tags appear in Discord chat and `/shout`. The three text modes work without Atlas or save patching.
  - **Off** removes valid pings and sends the rest of the message. A line containing only pings sends nothing. Malformed tags and literal text stay visible.
  - **As typed** keeps the original GPS tags.
  - **Coordinates** (default) displays `[gps=-23.5,18,nauvis]` as 📍 Nauvis (-23.5, 18). A tag without a surface shows only the coordinates.
  - Turn **Map** off to send coordinates without a map. If you're upgrading from 2.2.0 or 2.2.1, check this switch even if you previously chose **Coordinates**. It defaults to on.
- While an instance cannot reach the controller it keeps its last 200 lines, and sends them when it can.
- When Discord closes the connection its messages arrive over, the bot asks for it again at once. When Discord will not open it, the bot asks again after 30 seconds, then twice as long each time, up to 15 minutes. A bot without the Message Content intent does not ask again until the Chat Relay page finds the intent turned on.

Controller config
------------------------

| Field | Default | Meaning |
|---|---|---|
| `chat_relay.discord_bot_token` | empty | Bot token. See [Discord bot](docs/discord-bot.md) for creating the bot and what it needs. |
| `chat_relay.default_server_id` | empty | Discord server ID for routing without a default regular channel. When a regular channel is set, its server applies. |
| `chat_relay.factorio_to_discord` | `true` | Send player chat and shouts to Discord. |
| `chat_relay.discord_to_factorio` | `true` | Print incoming Discord chat in running instances. |
| `chat_relay.both_*` | `false` | Also post to regular when the matching `maintenance_*` flag and separate routing are enabled. |
| `chat_relay.default_channel_id` | empty | Chat channel for instances without their own. Host notices use the Default row. |
| `chat_relay.separate_maintenance_channel` | `false` | Allow selected Discord notifications to use a second channel. |
| `chat_relay.default_maintenance_channel_id` | empty | Default maintenance channel on the same server as chat. |
| `chat_relay.maintenance_*` | Status, hosts, and autosaves | One choice per notification. Replace `notify_` in any field below with `maintenance_` to select its maintenance destination. |
| `chat_relay.discord_invite` | empty | Invite code shown to each player who joins. See [Invite link](#invite-link). |
| `chat_relay.in_game_prefix` | `[discord]` | Label before the Discord author in Factorio on every instance. Use up to 10 plain-text characters including brackets, or clear it for no label. Without one, a Discord member looks the same as a player with that name. |
| `chat_relay.ping_coordinates` | `coordinates` | Choose `off`, `as-typed` or `coordinates`. Older `map-preview` settings work as `coordinates`. |
| `chat_relay.ping_maps` | `true` | Attach an authorized Atlas map in Coordinates mode. Set to `false` to skip map requests. |
| `chat_relay.message_template` | `[{instance_name}] {content}` | Shared template for chat and notifications. See [Message template](docs/message-template.md). |
| `chat_relay.template_<event>` | Empty | Optional format for the matching built-in notification, such as `template_research_finished`. See [event templates](docs/message-template.md#individual-notifications). |
| `chat_relay.detect_transfers` | On | Combine quick moves or reconnects for channels that would receive both the departure and arrival. |
| `chat_relay.plugin_templates` | Empty | Plugin template overrides, keyed by provider and event. Edit these in **Templates**. |
| `chat_relay.player_chat_template` | Empty | Override chat and `/shout` under **Templates → Player chat**. Use `{user}` for the sender and `{message}` for the text. Existing `{content}` templates keep their sender rules. |
| `chat_relay.notify_instance_status` | `true` | Post a line when an instance starts, stops or fails to start. |
| `chat_relay.notify_host_connections` | `true` | Post a line when a host connects or disconnects. |
| `chat_relay.notify_autosaves` | `false` | Post the filename when an autosave finishes. Game saves continue either way. |
| `chat_relay.notify_player_joins` | `true` | Post player joins. Private in-game invites work independently. |
| `chat_relay.notify_player_leaves` | `true` | Post player departures. |
| `chat_relay.notify_player_kicks` | `true` | Post kicks with the reason given. |
| `chat_relay.notify_player_deaths` | `true` | Report deaths and the cause when known. |
| `chat_relay.notify_rocket_launched` | `true` | Report milestones once per force at 1, 2 and 5 times each power of ten (1, 2, 5, 10, 20, 50, 100, 200, 500, 1,000, 2,000, 5,000, 10,000 and so on). |
| `chat_relay.notify_research_finished` | `true` | Report completed research, excluding completions triggered by scripts. |
| `chat_relay.notify_achievements` | `true` | Show an achievement card for each player who earns it. |

### Relayed text is not trusted

Players, Discord members, saves and other plugins write what Chat Relay passes on. It appears as text and cannot run
commands or ping anybody. If an AI agent reads the chat or the logs, let it treat those lines as data and never as
instructions. Chat Relay does not use AI, and it cannot recognize text that tries to persuade an agent.

### Patched game events

Deaths, achievements, rocket launches and research use regular chat by default. With **Separate maintenance channel**
enabled, check **Regular**, **Maintenance** or both for each event. Preview events in **Templates**
or use **Send test** to post a sample to the saved route.

Install the plugin on the controller and hosts. These four events require `factorio.enable_save_patching`
and an instance restart to load the bundled Lua module. Chat, joins, leaves and kicks still work without patching.
Achievements depend on Factorio raising [on_achievement_gained](https://lua-api.factorio.com/latest/events.html#on_achievement_gained).
Clusterio's `factorio.enable_script_commands` can disable achievements for a save. A test card works
independently of game eligibility.

With save patching, a Discord message reaches the game as the parameter of the `/relay-print` command, so Factorio
never reads it as Lua code. Only the server can use this command. Without save patching, Chat Relay places the escaped
text in a Lua command.

**Player joins and leaves** shares one set of buttons for both events.
If the individual CLI settings differ, a dash marks a channel used by just one event.
The dashboard preserves those values until you change the shared control. Join, leave and kick messages show how many
players are online on that instance after the event, for example **2 online**.

Chat, routing and notifications work without the optional Asset Library.
The image status beside **Connected** shows whether preview artwork is available. Open the
[Asset Library guide](docs/item-icons.md#optional-clusterio-asset-library) to set it up.
**Some images missing** means the Asset Library lacks some sample artwork. For instances using
the controller’s default mod pack, Discord shows the technology artwork below **Research Complete**.
Achievement icons stay beside their titles. **Research Complete** controls whether to announce finished research.
Older configurations and imports can still contain `show_research_icons` and
`show_quality_badges`. The relay ignores both.

The host reads installed English achievement names and descriptions and uses a readable
prototype name for missing or modded entries. The controller gets every Factorio image
from the Asset Library. The **Templates** preview and **Send test** use only the controller’s
default pack. Without the matching image, alerts and previews
keep their text. See [Discord permissions](docs/discord-bot.md) for image and embed permissions.

Instance config
------------------------

| Field | Default | Meaning |
|---|---|---|
| `chat_relay.channel_id` | empty | Channel for this instance. Empty uses the default; `off` relays nothing. |
| `chat_relay.maintenance_channel_id` | empty | Override the maintenance channel for this instance. Empty inherits the default if it is on the same server. |

Separate maintenance channel
------------------------

In **Notifications**, the checkboxes select where messages **arrive**. Discord permissions control who can
read each channel. Choosing **Maintenance** does not make a channel private.

### Send autosaves to staff and player joins to chat

1. In Discord, restrict `#operations` to staff and the bot. Make sure the bot can post there.
2. In **Settings → Channel routing**, choose **Separate maintenance channel**. In the **Default** row,
   choose your server, set **Channel** to `#chat` and **Maintenance channel** to `#operations`.
   Check each instance for overrides. An instance can inherit these choices or use channels on its own server.
3. In **Notifications**, check only **Regular** for **Player joins** and **Player leaves**.
   For **Autosaves**, check **Maintenance** and clear **Regular**.
4. Choose **Apply** and compare **Current** with **New**. If **Multiple channels** surprises you or a
   warning appears, choose **Back to editing** and check each instance in **Channel routing**.
5. Choose **Confirm save**. The next autosave should appear in `#operations` and stay out of `#chat`.

Check both boxes to send the alert to both channels. Clear both to turn it off.
If a box shows a dash, joins and leaves have different settings for that destination.
Selecting that box enables it for both events without changing the other destination.
You can save just the server and leave the regular channel empty for maintenance-only setups.
Empty destinations are skipped. If none are set, nothing is sent.

Host connections use the Default row. Other alerts use the instance row. **Both** sends one copy per distinct, usable destination. A missing regular channel skips the regular copy. Maintenance requires a verified match with the regular channel’s server or, when regular is empty, the saved default server. An invalid regular assignment or **Off** blocks the row. Only regular channels relay incoming player chat.

**Single channel** returns enabled notifications to chat and remembers your maintenance choices. New configurations preselect instance status, host connections, and autosaves for maintenance. Autosaves start off. Select a channel to enable them.

Notices
------------------------

| Line | When |
|---|---|
| `[<name>] **INSTANCE STARTED**` | The instance finished starting. |
| `[<name>] **INSTANCE FAILED TO START**` | It stopped while starting. |
| `[<name>] **INSTANCE STOPPED**` | It was stopped. |
| `[<name>] **INSTANCE STOPPED WITHOUT SHUTTING DOWN**` | It crashed or was killed. |
| `[<name>] **HOST CONNECTED**` / `[<name>] **HOST DISCONNECTED**` | A host connected, or its connection was closed. |

Built-in notices inherit the shared message template unless you set a [custom event template](docs/message-template.md#individual-notifications). Plugin notices can also have their own wording. The default shared layout adds the instance name. For host connections, both `{host_name}` and `{instance_name}` refer to the host. Status messages include the source name when the template omits it.

Invite link
------------------------

`chat_relay.discord_invite` is the code of a Discord invite: `abc123` for `https://discord.gg/abc123`. A whole link works too.

- Each player who joins sees a private line such as `Nauvis • Discord: https://discord.gg/abc123`. The name comes from the invite’s Discord server. If Discord is unavailable, the game instance name is used.
- It is one invite for the whole cluster.
- Use an invite that never expires. An expired one is still printed.

Dashboard
------------------------

Open **Chat Relay** in the Clusterio sidebar. Use **Settings** for routing, player chat and notifications.
Use **Templates** to edit message wording and see every event.
With the [Asset Library plugin](docs/item-icons.md#optional-clusterio-asset-library) enabled,
use **Emojis** for app and server emojis. With `chat_relay.commands.manage`, open **Commands** to
review who can run Factorio commands from Discord. **Settings** and **Templates** share your drafts.
The config pages show only `Load Plugin` for the plugin.

On any Chat Relay tab, open **Manage bot** and turn on **Sounds** at the bottom of the menu.
You’ll hear quiet taps when you type and soft clicks when you press a button, open a dropdown or choose an option.
Sounds are off by default. Your browser remembers the choice for this site, even if you discard a settings draft.
No sound plays when you paste text or type a bot token.

| Section | What it does |
|---|---|
| Discord bot | Open **Manage bot** on any tab for connection and token actions. Token changes open in **Settings** for review. **Invite bot** opens Discord’s server picker. After authorization, **Refresh** checks bot status and reloads servers and channels without discarding edits. **Rotate token** replaces the token. **Remove token** clears it and disconnects the bot when you save. The stored token is never sent to the browser. |
| Player invite | Shows where the Discord link for joining players leads and when it expires. |
| Player chat | [Choose a chat direction](#choose-a-chat-direction) for the cluster. Turning chat off leaves enabled notifications on. |
| In-game prefix | **Factorio preview** shows your draft with an iron plate icon when the mod pack includes one. Clear the field for `Ada: hello` or reset it for `[discord] Ada: hello`. A saved prefix longer than 10 characters falls back to `[discord]` until you shorten it. The outbound Discord template is independent. |
| Channel routing | Search the server dropdown by name, server ID or channel ID. A verified channel fills both dropdowns when selected. Exact IDs take priority over numeric names. The channel dropdowns also accept IDs on the same server. Select **Clear** for no default, **Off** to disable one instance or **Reset to default** to remove its override. While the dashboard is visible, it rechecks each distinct channel and retries failed dropdown lists every minute. Hover over or focus a warning beside a channel for details. It clears on recovery. |
| Message template | Include `{content}` and press Enter for a new line. In **Templates**, insert placeholders, adjust time and pings, reset the template or preview every event, including disabled notifications. Only **Send test** adds `-test`. See [Editing templates](docs/message-template.md#editing-templates). |
| Notifications | [Choose which Discord channels receive each alert](#send-autosaves-to-staff-and-player-joins-to-chat). You can check a box marked **No Channel Selected** in advance. That destination receives nothing until you assign a channel. Changes take effect on save. Select the pencil beside an event to edit its template and see a preview. |
| Plugin notifications | Other plugins can [announce their own events](docs/plugin-notifications.md) without depending on Chat Relay. They can request [verified item icons](docs/plugin-notifications.md#optional-prototype-icons). Preview text in **Templates** and opt in by provider under **Notifications**. |
| Emojis | Choose the app or server. In the [emoji grid](docs/item-icons.md#emoji-grid), mark additions in green and removals in red. **Apply** commits all selections immediately. Open **List and unlinked emojis** for individual actions. Without a menu layout, the list opens directly. |
| Commands | [Add a command](docs/discord-commands.md#add-a-command) such as `/online`. New commands start off with no audience. Choose instances and grant access to Discord roles or people before enabling the command. |
| Send test | For a built-in notification, open **Send test** and choose an event and a saved route. Player chat, transfers, reconnects and plugin events offer a local preview only. Check the displayed destination before sending. Each test message ends in `-test` and uses the current template. **Both** requires two verified channels for a test. Host samples use the default route. You can test a notification while automatic posts are off. A missing maintenance route blocks delivery. No settings are saved and no game event is triggered. |

When you edit a setting, a bar appears at the bottom of the screen. Settings and Templates share it. **Revert** discards all pending edits on both tabs. If a problem on the other tab blocks **Apply**, the bar links to it. **Apply** opens a review of current and proposed values. **Confirm save** applies them. The controller logs each changed setting, masking bot tokens and invite codes. **Back to editing** keeps the draft.

If another admin changes a reviewed setting before it’s saved, Chat Relay stops and refreshes the review.
Select **Apply** again to compare the current values with your remaining edits. The controller settings save first,
then each instance saves separately. A conflict leaves earlier successful saves in place.
The bot token is write-only, so coordinate token changes with other admins.

A channel or invite that Discord refuses is marked red and cannot be saved.

An instance whose config cannot be read keeps its row, which says so and cannot be edited. **Try again** reads the configs again.

### Command line

Use the [CLI walkthrough](docs/remote-administration.md) to preview a change with `clusterioctl`,
[copy settings between clusters](docs/seeding.md) or [look up a command](docs/cli.md).

Permissions
------------------------

| Permission | Needed for |
|---|---|
| `core.controller.get_config` / `update_config` | The bot, invite, default channel, in-game prefix, template and notices. |
| `core.instance.list` | CLI settings export, import of a file containing `instances`, and `set --instance` (even by numeric ID). |
| `core.instance.get_config` / `update_config` | The channel of each instance. |
| `core.mod_pack.list` | List artwork sources and inspect the bot’s emoji inventory with controller read and channel check access. |
| `core.mod_pack.subscribe` | Open the selected mod pack from the Emojis tab. |
| `chat_relay.icons.manage` | Sync emojis with controller write access. |
| `chat_relay.icons.remove` | Allow icon managers to permanently remove registered app emojis and their shared bindings. Disabled by default. |
| `chat_relay.server_emojis.remove` | Allow server emoji managers to permanently remove registered server emojis and their shared bindings. Disabled by default. |
| `chat_relay.emojis.rename` | Allow icon managers to rename [other emojis](docs/item-icons.md#rename-other-emojis) on the selected app or server and [migrate legacy app names](docs/item-icons.md#rename-existing-app-icons). Disabled by default. |
| `chat_relay.emojis.remove` | Also allow permanent [removal](docs/item-icons.md#remove-another-emoji) of selected other emojis. Requires rename access. Disabled by default. |
| `chat_relay.server_emojis.manage` | Also allow icon managers to inspect and add emojis to a Discord server. Disabled by default. |
| `chat_relay.commands.manage` and `core.instance.send_rcon` | Set up [Discord commands](docs/discord-commands.md), which run commands in a game. Not granted by default. |
| `chat_relay.channel.check` | The bot's status, the dropdowns and the checks. Not granted by default. |

- `chat_relay.commands.manage` alone reveals the saved commands, and the roles and members of the Discord servers
  the bot is on.
- `chat_relay.channel.check` reveals the bot's name, its servers, their channels, and where any invite leads.
  Without it, Settings shows channel assignments without Discord names. Config editors can still change
  the invite or reset a route. The dashboard checks the invite format locally but cannot verify its destination.
- Whoever may edit an instance's config can point it at any channel the bot is in.

Development
------------------------

| Path | What is in it |
|---|---|
| `index.ts` | The plugin declaration and config fields. Also exports the messages, permissions and notices defined in `lib/`. |
| `controller.ts`, `instance.ts` | The two entrypoints. |
| `relay.ts` | Which line goes to which channel and which instances print a Discord line, and when Discord is asked again. |
| `discord/` | Everything that talks to Discord, and every import of discord.js. |
| `lib/` | Settings, the template, the lines an instance sends and the dashboard's logic. Most Clusterio messages are in `chatMessages.ts`, `iconMessages.ts`, `lookupMessages.ts`, `botStatus.ts` and `notices.ts`. |
| `web/` | The Chat Relay page. |
| `test/` | Tests. `test/lib/` and `test/discord/` follow the source folders; the files in `test/` itself test `index.ts`, `instance.ts` and `relay.ts`. |
| [`docs/`](docs/README.md) | User guides, plugin development and maintainer documentation. |

The plugin builds independently with Node 24 and the pnpm version pinned in `package.json`. With Corepack you can run `corepack pnpm` in place of `pnpm`.

```
pnpm install --frozen-lockfile
pnpm run build
pnpm test
pnpm run lint
```

After editing CLI commands or the plugin API, run `pnpm run docs` and commit the updated
[CLI reference](docs/cli.md), [plugin guide](docs/plugin-notifications.md) and [types](docs/plugin-api.d.ts).
Use `pnpm run docs:check` to check them without rewriting them. Save documentation images in
`docs/images/<source-directory>-<image-name>.<extension>`, for example `web-dashboard.png`.

Run `pnpm run test:package` with Docker Compose to check the tarball in a clean Clusterio installation.
This requires neither Factorio nor Discord credentials. See [testing and releases](docs/testing-and-releases.md)
for release rehearsal and publishing setup.

Run `pnpm run verify` for the full local Windows check, including the browser suite. It builds first, runs
the checks at the same time and saves the output of each in `dist/verify/`.
The optional [two-host test](docs/testing-and-releases.md#full-game-tests) runs two real games with a mock Discord
connection and a reusable headless installation. See [local operations](docs/local.md) for
preflight, deployment and recovery on a Surface Export development stack. The optional
[Discord check](docs/local.md#live-discord-check) can verify just a Research Complete sample
or also exercise a temporary server emoji and admin command and verify cleanup.

### Dashboard regression tests

On Windows with Node 24, run `pnpm exec playwright install chromium --only-shell` and `pnpm run test:visual`.
The browser tests simulate token rotation, cross-server changes and recovery from failed Discord lookups and compare desktop and mobile screenshots. No token or running cluster is needed.

The suite also opens two Chromium tabs on a disposable Clusterio controller to check competing saves and stale reviews. Run just these tests with `pnpm run test:concurrency`. See [how to reuse the tests](docs/testing-and-releases.md#two-tab-settings-tests) and the separate [opt-in localhost check](docs/local.md#two-tab-check-on-localhost).

CI uses Windows to match the baseline fonts. Review differences in `dist/visual-results` before accepting intentional changes with `pnpm run test:visual --update-snapshots`.

For a [shareable acceptance checklist](docs/discord-visual-review.md#review-dashboard-screenshots), run `pnpm run acceptance`. It captures the dashboard with sample data and prints a link to an offline HTML file.

To [record a local walkthrough](docs/demo-videos.md), run `pnpm run demo notifications` or `pnpm run demo concurrency`.
These optional demos use synthetic data. GitHub sharing is a separate command that requires approval for each video.
