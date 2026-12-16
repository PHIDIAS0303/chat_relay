# Changelog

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
