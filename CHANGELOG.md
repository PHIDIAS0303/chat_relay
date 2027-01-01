# Changelog

## Unreleased

## v2.3.2

### Features

- In player chat and `/shout` templates, use `{message}` for the text without the sender. Pair it with `{user}` to place the name yourself. `{content}` keeps its existing behavior. #140
- In kick templates, use `{reason}` for the reason alone. It stays blank when no reason was given. #140
- In research templates, use `{technology_name}` and `{technology_level}` separately. The level stays blank for research without a level. Saved `{technology}` templates still show the name and level together. #140

If an older host omits a requested kick or research field, Chat Relay uses the original game message.

## v2.3.1

These notes cover the upgrade from 2.2.1. The plugin code is unchanged from 2.3.1-beta.1.

### Before you upgrade

- **Back up the controller and instance configurations.** Keep a 2.2.1 export for comparison. An export omits some defaults, and importing it leaves unlisted settings in place. Update the controller, all hosts and the CLI together. #103 #187
- If you use Discord emojis, stop the controller and back up the `chat-relay-icons-*.json` files in its database directory. Settings exports omit these links. #186
- **Review plugin events after importing a 2.2.1 export.** The export can omit events you turned **Off**. Existing choices on the destination stay in place for omitted events. On a fresh controller, the plugin’s default can turn them on. Check **Settings → Notifications** before connecting the bot. #116 #119
- Chat Relay still imports version 1 files. Exports use version 2 for shared-layout message bodies, plugin template overrides and custom map or transfer options. Older readers cannot use every new template, even in a version 1 file. #142
- **Check your Atlas maps.** Upgrading from 2.2.0 or 2.2.1 with **Coordinates** and an authorized Atlas share can bring map images back to Discord. For coordinates alone, turn off **Map** under **Templates → Player chat → Pings**. The help is now beside that setting. #114 #180
- Factorio artwork now comes from the optional Asset Library for the controller’s default mod pack. Chat Relay includes the optional 0.10.1 reader. If you use the former `graphics` plugin, update Chat Relay first, then switch to `asset_library`. Use the plugin and service from the same Asset Library v0.10.1 release. The Emojis tab stays hidden until the plugin is enabled. Chat and text notifications work without it. #128 #157 #158
- **Review commands from development builds.** Saved commands keep their on/off state, roles and people. Discord administrators who relied on automatic access will need an explicit grant. Review each audience under **Commands → Edit access**. #167

### For operators

- **Player chat** shows the direction of chat. The blue arrow points from Factorio to Discord and the yellow arrow points back. With **Separate maintenance channel** enabled, check **Regular**, **Maintenance** or both for each notification. Clear both to turn it off. Discord permissions control who can read each channel. #176 #181
- In **Settings** and **Templates**, choose **Apply** to compare **Current** and **New** for each edit. The review summarizes notification destinations and flags missing channels. Choose **Back to editing** to check individual routes. #184
- Edit the default wording for built-in and plugin notifications in **Templates**. Use a shared layout or a complete message, toggle variables, add inline code and check the highlighted preview. Autosave notices now say “Autosave complete” and let you place `{filename}` in the template. #142
- When your bot has no servers, the dashboard shows how to invite it and refresh the list. Notification rows are more compact. Expand each plugin separately in Settings and Templates. The active template and search matches stay visible. #164 #165
- Joins and leaves can combine into a single transfer or reconnect notice. Turn off detection under **Player joins and leaves** for separate notices. Rocket milestones now follow 1, 2, 5, 10, 20, 50 and so on for each force. #87 #104
- Search the Factorio emoji grid and apply a batch of changes. Matching objects share a verified emoji within the same pack and destination. Remnants and explosions stay out of the picker. The grid appears while data loads and the slot meter distinguishes pending changes from actual use. #143 #145 #155 #185
- **Apply in the grid permanently deletes all emojis marked for removal**, including hidden selections, without a second prompt. Deletions affect every pack using those Discord emojis. The toolbar shows progress and lets you stop after the current emoji. #166 #186
- Research Complete uses native technology artwork below the title when available. #148
- Use **Commands** to prepare Factorio commands with player, word or integer parameters and select the instances they may reach. New commands start off with no audience. Grant access by Discord role or user, or explicitly allow all Discord administrators on the selected server. The bot checks access for player suggestions and command execution. #135 #167
- Manage saved commands, templates, plugin notification routes and Discord emojis with `clusterioctl chat-relay`. Use `--dry-run` to preview `set` or `import`. The `token` command writes immediately. The CLI reference groups commands by task and shows required arguments. #146 #187

### For plugin authors

- Register events through `chatRelay.events` with their template, sample data, variables and default routing. An event that defaults to maintenance alone waits for a separate maintenance channel. Operators can override the default, including routing an event to a public channel. Existing `chatRelayV1` integrations keep working. Test registration with `connect` from `@phidias0303/chat_relay/dist/node/contract.js`. #116 #119
- Offer variables to other templates through your plugin's namespace. A placeholder such as `{file.txt}` now renders blank when no provider supplies it. Imports preserve omitted plugin notification routes. Including `plugin_templates` replaces all plugin wording overrides. #73 #112

### Fixes

- A conflicting settings save identifies what changed and keeps pending edits. If another operator changes notification routing while you switch channel modes, review the new values before confirming again. Coordinate bot token changes separately because the token is write-only. #149 #184
- The Commands picker keeps the draft if another operator deletes the command. **Edit access** keeps keyboard focus while opening, so pressing Space reaches the intended control. #154 #172
- Chat Relay checks the Discord listing before changing or removing it. If another operator turns a command off while you edit the description, it stays off. If Discord cannot restore the previous listing, check the command in Discord before replacing it. #183
- Retyping an event’s exact default wording with **Use shared layout** on restores inheritance. With that switch off, the same words still replace the entire message. #182
- Chat and shouts containing GPS pings still reach Discord if Atlas fails to look up the world ID. #173
- In the emoji list, **Show more** moves keyboard focus to the first new row. #174
- The maintenance picker distinguishes an empty selection from an inaccessible channel or one that matches regular chat. An alert stops if its maintenance route changes during permission checks. #106 #159
- The controller can start and retry after a Discord receiver startup failure. Rate limits use elapsed time. Logs report dropped events and renewed delivery failures while keeping incoming chat and invite links out of game delivery logs. #129 #136 #138 #139
- Patched saves receive Discord text as a command parameter. Unpatched saves keep escaped input and report Factorio errors when delivering messages or invites. #125 #137
- Player text and plugin fields have stronger protection against unintended Discord formatting, links and misleading names. Malformed saved plugin templates no longer erase other templates. #120 #126 #144
- Channel checks reuse server details. Logs explain failed artwork, map, test notification and emoji operations. #108 #121 #122

### Development

- The package tests exercise the plugin with and without Asset Library. The dashboard suite checks concurrent saves in two tabs. Live Discord checks and demo uploads each require explicit opt-in. #147 #150 #151
- The game tests remove their temporary Docker image tags after each run. CI reports coverage and dashboard bundle sizes to Codecov. Dependabot checks dependencies weekly and skips routine major updates to Node types and Undici. #75 #175 #177 #178

## v2.3.1-beta.1

See the [beta release notes](https://github.com/PHIDIAS0303/chat_relay/releases/tag/v2.3.1-beta.1) for the original test instructions and upgrade guide.

## v2.3.0

This build was never published to npm. Its changes and the fixes that followed are included in 2.3.1.

## v2.2.1

### Fixes

- Chat Relay now starts when the optional Asset Library is missing or fails to connect. Player chat and notifications still reach Discord as text without exported images. No configuration change is needed.

### Changes

- Rocket counts and research levels use thousands separators for readability. #66

## v2.2.0

### Chat and routing

- Choose a default Discord server without selecting a regular channel. You can run maintenance alerts alone, route to active threads and clear an individual destination with the inline × or Delete. Clearing an instance override restores inheritance. #64
- Use the Game and Discord buttons to choose which side can send player chat. The arrow shows the direction. In Player chat and Notifications, select one side and then the other to enable both. With both selected, click a side to keep just that one. Click it again to turn it off. The center icon toggles both together. Both chat directions start enabled. Turn both off to keep notifications only. With separate channels enabled, each alert can go to Regular, Maintenance or Both. If both routes point to the same channel, it receives one copy. #64
- Customize the in-game Discord prefix, preview it or clear it. Discord display names remain readable when formatting is unavailable. #28 #50
- GPS pings show a location and coordinates by default. Choose As typed to keep the original tag, Off to suppress pings or an Atlas map preview with coordinates as a fallback. #36 #37

### Notifications and templates

- Use `{user}` and `{host_name}` in message templates. Give player chat and `/shout` their own format. Override individual built-in notifications and check the result in Extended preview. Clear an override to restore the shared format. #58 #59
- Joins, leaves and kicks include the online player count. Joins and leaves share a row and retain separate templates. Existing mixed settings stay intact until edited. #35 #59
- Research Complete controls the announcement. Available artwork appears automatically. The dashboard links to setup instructions when exports are missing or incomplete. #35 #54
- Controller plugins can offer notifications such as Surface export finished, with optional Factorio icons and a text fallback. New plugin notifications start disabled. #53 #57

### Discord emojis

- Manage app and server emojis in the Emojis tab. Search and filters persist across destinations. See free slots, shared artwork and which emojis are already on Discord. #54 #56 #62
- Add emojis with readable names and remove them individually or in bulk. Review shared entries and recovered slots before confirming a permanent deletion. #54 #61 #62
- Item, entity, fluid, virtual signal, planet and location links can show verified emojis alongside readable names. Item qualities use the base icon. #44 #62
- Diagnose artwork, capacity and mappings with `clusterioctl chat-relay icons doctor`. The persistent registry supports recovery after interrupted uploads and container replacement. #44 #52

### Operations and upgrade notes

- Update the controller and hosts together. The default in-game prefix is `[discord]`. Saved prefixes longer than 10 characters fall back to the default until edited. #28 #50
- Give the bot **Send Messages in Threads** for thread destinations and **Attach Files** for Atlas previews. Missing destinations are skipped. Settings changes now log at verbose level. #37 #64
- Chat Relay installs `@solarcloud7/clusterio-asset-library` 0.3.0 automatically. Graphics remains optional. The relay can use the same mod pack's standard Clusterio export when the enhanced catalog is unavailable. Invalid tiles no longer hide valid neighboring icons. #47 #48 #49 #55 #60
- The old `show_research_icons` and `show_quality_badges` settings are ignored. Keep the emoji registry on persistent storage and review operator permissions for renaming and removing emojis. #52 #54 #61 #62
- Added deployment and rollback tools, isolated two-host game tests and package checks. npm releases now use staged approval with automated GitHub release finalization. #21 #22 #30 #51

## v2.1.0

### Features

- Discord now reports player deaths with the cause when Factorio provides it. #13
- Achievement unlocks appear as Discord cards with a text fallback. #14
- Both notifications start enabled in the regular chat channel. Each can be previewed, disabled or routed to maintenance independently. #15
- Rocket milestones and completed research have their own previews and notification settings. Both default to regular chat. #18
- Use exported achievement icons for Discord cards, previews and tests, with installed game artwork as a fallback. #14
- The time selector offers Off, Discord and UTC. Saved two-clock templates still work.
- Release automation checks the packaged plugin in Clusterio and keeps prereleases off npm's `latest` channel. #4 #5 #10

### Fixes

- Backticks in player names no longer break Discord formatting. #15
- Patched saves report disconnect reasons without duplicating join and leave notices. Kicks keep their separate setting. #18

### Upgrade notes

Upgrade the controller and hosts together. Enable save patching and restart instances to load the player events.
Only eligible saves can report achievement unlocks. Give the bot **Embed Links** for cards and **Attach Files** for available thumbnails.

## v2.0.0

### Breaking

- `chat_relay.discord_channel_mapping` is removed. Set `chat_relay.channel_id` on each instance, or `chat_relay.default_channel_id`.
- `chat_relay.datetime_on_message` is removed. Lines no longer start with the time. Add `{datetime}` to `chat_relay.message_template` for it.
- What a player types is shown in Discord as typed. Formatting, masked links and mentions in it do nothing.
- The controller and every host are updated together: an instance on an older version prints nothing that is written in Discord.

### Features

- Added `chat_relay.default_channel_id` and a per-instance `chat_relay.channel_id`, with `off` to relay nothing.
- Added message templates with `{content}`, `{instance_name}`, Discord timestamps (`{datetime}`) and UTC (`{utctime}`).
- Added a maintenance channel for selected notifications and optional autosave filename alerts.
- Added settings review, per-event previews, test messages and CLI settings import and export.
- Added `chat_relay.discord_invite`, shown to each player who joins.
- Added instance start and stop notices and host connection notices.
- Added a Chat Relay page to the web interface for every setting.
- Added the `chat_relay.channel.check` permission for the bot status and the lookups on that page.
- Added channel and Message Content intent checks, written to the controller log.
- The bot asks Discord again for the connection its messages arrive over when Discord closes or refuses it. The Chat Relay page says while it is down.
- An instance keeps its last 200 lines for a controller it cannot reach.

### Fixes

- A mention typed in the game is no longer posted with a stray `>`.
- The Chat Relay page no longer waits forever when one config cannot be read.
- Queued lines resume in order when the controller connection recovers.
- Player counts account for host updates before or after a join, leave or kick.
- Channel diagnostics follow enabled notification routes.

## v1.0.7

- Change of license and build method

## v1.0.6

- Bidirectional

## v1.0.5

- Action and player count

## v1.0.3

- Changed to TS

## v1.0.0

- Initial
