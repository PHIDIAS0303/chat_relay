# Chat Relay documentation

## User guides

Setting up your first server? [Create and connect the Discord bot](discord-bot.md),
then [choose where messages go](../README.md#dashboard).

| I want to… | Start here |
| --- | --- |
| Set up player chat and alerts | [Chat direction](../README.md#choose-a-chat-direction) · [Regular and maintenance channels](../README.md#send-autosaves-to-staff-and-player-joins-to-chat) |
| Change how messages look | [Templates, variables and previews](message-template.md) |
| Add Factorio emojis to Discord | [Emoji grid and Asset Library setup](item-icons.md) |
| Let Discord users run a command in Factorio | [Slash commands and access](discord-commands.md) |
| Manage Chat Relay from a terminal | [CLI walkthrough](remote-administration.md) · [Command reference](cli.md) |
| Copy settings to another cluster | [Export, import and Docker setup](seeding.md) |
| Check what an operator can change | [Clusterio permissions](../README.md#permissions) · [Discord bot permissions](discord-bot.md#what-the-bot-needs) |

## Plugin development

- [Offer an event and its template](plugin-notifications.md#example) from your plugin.
- [Test delivery](plugin-notifications.md#test-your-plugin) and [support older versions](plugin-notifications.md#support-older-versions).
- [Look up the TypeScript definitions](plugin-api.d.ts).

## Maintainer documentation

- [Build Chat Relay and regenerate the references](../README.md#development).
- [Run checks and prepare a release](testing-and-releases.md). Before removing a fallback, [check which versions still use it](compatibility.md).
- [Verify or roll back a local deployment](local.md).
- [Review dashboard and Discord screenshots](discord-visual-review.md) or [record a walkthrough](demo-videos.md).
