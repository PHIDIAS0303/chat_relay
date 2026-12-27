# Changelog

## Unreleased

### Changes

- Chat Relay automatically links matching objects to a verified emoji in the same mod pack and destination. The picker skips remnants and explosion effects and no longer needs manual linking buttons.
- Edit each message on the Templates tab, including those from other plugins. New wording can use the shared layout or replace it. Existing custom messages keep their full format. Deaths, achievements, rockets and research gain `{cause}`, `{achievement}`, `{count}` and `{technology}`. Older hosts fall back to the original message when required data is unavailable.
- An export that uses the new wording is version 2, which Chat Relay 2.2.1 and older cannot import. Version 1 exports still import.
- Other plugins can offer an event with one small `chatRelay` object: when it happens, its variables and its default wording. Chat Relay works out the rest and logs what is wrong with a definition. Plugins that use `chatRelayV1` keep working. #112
- Authors of other plugins can import types for their events, and test their link with `connect`, from `dist/node/contract.js`. It reads a plugin with Chat Relay's own code, so an update that no longer fits fails their tests. #112
- A plugin can start its event switched on and choose where it goes. An admin's choice always wins. An event for the maintenance channel alone waits until maintenance has its own channel. #112
- A plugin can offer variables to every template, such as `{exp_server_list.display_name}`. They are under **More variables**, and stay blank without the plugin. A saved template with text such as `{file.txt}` now shows a blank there. #73
- An import changes only the plugin events that its file mentions. It used to turn the others off. To turn an event off, list it with `"enabled": false`.
- Quick moves and reconnects combine into one announcement in channels that receive both events. Detection is on by default. Turn it off under Player joins and leaves for immediate, separate announcements.
- Factorio artwork is an optional feature that needs the Asset Library, a Clusterio plugin, and covers the controller's default mod pack. Chat, notifications, settings and unlinked emoji management work the same without it, but you no longer see images that came from an ordinary Clusterio export or installed game files: achievement and research thumbnails and the Factorio icons in the Emojis tab, where you add, check and remove registered emojis. Instances using another mod pack also get announcements without thumbnails. #63
- Emojis already added to Discord stay registered and keep appearing in chat without a catalog. Once you set one up, entries with different artwork show **Changed** and use text until you sync them. You can remove a **Changed** or **Unused** entry to reuse its emoji slot. #63
- Chat Relay installs `@solarcloud7/clusterio-asset-library` 0.9.0. It remains optional and the relay starts without it. Artwork comes from the Clusterio plugin `asset_library` or from `graphics`, its earlier name. Update Chat Relay before you replace `graphics`. The dashboard and `icons doctor` now call this source **Asset Library**. #63
- Discord admins, and the roles and people you choose, can run prepared Factorio RCON commands from Discord, such as `/online`. Set them up on the new **Commands** tab, and choose who can use each and on which instances. A command can have parameters: a player, a word or a whole number. Discord suggests the players who are online. None exist until an admin adds one. See [Discord commands](docs/discord-commands.md).
- Text from Discord reaches a patched save as the parameter of a Chat Relay command, so Factorio never reads it as Lua code. A save without save patching keeps the escaped Lua command.

### Fixes

- The Emojis tab stays fast with thousands of emojis. It shows the first 100 and adds more as you scroll. Search and **Select all** still cover all of them.
- Adjusting the controller's clock no longer changes how quickly rate limits refill for Discord chat, plugin events, test notifications and Atlas requests.
- An unexpected error while Chat Relay starts to receive from Discord no longer keeps the controller from starting. Sending keeps working, the error is logged once, and Chat Relay tries again after 30 seconds and then less often. If the controller's environment has a `SHARDS` or `SHARD_COUNT` that discord.js cannot use, trying again does not help: correct it and restart the controller.
- Channel checks load faster because channels on the same Discord server share its details instead of asking for them again. #78
- An alert is no longer posted to a maintenance channel that was changed or turned off while Discord was checking permissions. #106
- Text that somebody typed no longer starts a heading or a list in Discord, and the names of instances and hosts appear as typed. Formatting in a name is shown as plain text, and custom Discord emojis keep working.
- A Discord member named `<server>` no longer looks like the server in Factorio when the in-game prefix is empty.
- A Discord message that was built to be slow to clean no longer delays the games on a host.
- Chat Relay logs that a plugin sends too many messages, that chat was dropped because Discord was slow, and at each start that a saved choice for an event is invalid, until the settings are saved. Up to 1,000 lines wait for each channel, and a very long line is cut after five messages.
- Control characters in names, settings files and data from a save no longer reach Discord, the log or the terminal.
- One invalid saved template for a plugin event no longer erases the others when the controller starts. The controller log names each template that was dropped and why.
- When two admins change the same dashboard setting, including an instance channel, the second save stops and names what changed. The next review shows current values beside the remaining edits, including changes to plugin events and templates. Changes already saved on other rows stay in place. Coordinate bot token changes separately because the token is write-only.
- The controller log now says when messages are lost: when another plugin sends events too fast, when an event of a plugin that uses `chatRelayV1` is too long or does not match its sample, and when a game server that worked again cannot be reached another time.
- A missing or damaged Clusterio icon export no longer hides available Asset Library artwork. #63
- Chat Relay no longer writes incoming Discord chat to the verbose log or repeats chat and invite links in errors when sending them to Factorio.
- On saves without patching, Chat Relay now reports an error reply from Factorio when sending Discord chat or an invite.
- The controller log gives the reason when an icon or emoji action, an icon refresh or an icon sync fails.
- The controller log gives the reason when artwork, an Atlas map or a test notification fails, and a refused test shows it on the dashboard. The instance log names invalid events from the save.

### Meta

- Dependabot checks pnpm dependencies and GitHub Actions weekly. It groups minor and patch updates to development dependencies and opens separate pull requests for major upgrades. #8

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
