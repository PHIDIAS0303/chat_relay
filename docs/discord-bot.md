Discord bot
========================

What the bot needs
------------------------

| Kind | Name | Needed for |
|---|---|---|
| Scope | `bot` | Joining a server. |
| Permission | View Channels | Seeing the channel. |
| Permission | Send Messages | Game to Discord. |
| Permission | Embed Links | Optional for achievement cards and research thumbnails. Without it the bot sends text. |
| Permission | Attach Files | Optional for achievement and research images from the mod pack’s catalog. |
| Permission | [Create Expressions](https://docs.discord.com/developers/resources/emoji#create-guild-emoji) | Optional for adding [server emojis](item-icons.md#choose-a-destination). Only grant it on servers where the bot should add emojis. |
| Permission | Send Messages in Threads | Only when the channel is a thread. |
| Privileged intent | Message Content | Discord to game. |

- The invite requests `19456` for chat and achievement cards, or `274877926400` with threads.
- For an existing bot, grant **Embed Links** in the destination channel. Grant **Attach Files** there to allow thumbnails.
- Nothing else: no Administrator, no Read Message History. [Discord commands](discord-commands.md) need no further permission or intent.

Reference: [permissions](https://docs.discord.com/developers/topics/permissions), [privileged intents](https://docs.discord.com/developers/events/gateway#privileged-intents), [bot authorization](https://docs.discord.com/developers/topics/oauth2#bot-authorization-flow).

Create the bot
------------------------

1. [Developer Portal](https://discord.com/developers/applications) → **New Application**.
2. **General Information** → copy the **Application ID**.
3. **Bot** → **Reset Token** → copy the token. It is shown once.
4. **Bot** → **Privileged Gateway Intents** → turn on **Message Content Intent** → save.

Add it to a server
------------------------

You need **Manage Server** there.

1. With the bot connected, open **Chat Relay → Manage bot → Invite bot**. The link requests View Channels, Send Messages and Embed Links. For threads, use the following link with your Application ID instead.

   ```
   https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot&permissions=274877926400
   ```

2. Pick the server → **Authorize**.
3. Private channel: **Edit Channel** → **Permissions** → add the bot → allow **View Channel** and **Send Messages**.
4. Click **Refresh** in the Discord bot panel to reload the server and channel lists.

To preselect a server for a local build, put `VITE_CHAT_RELAY_INVITE_GUILD_ID=<server ID>` in `.env.local` before building. The ID is visible in the dashboard bundle. Discord still lets you choose a different server.

Connect it to the cluster
------------------------

1. Web UI → **Chat Relay** → **Bot** row → paste the token → **Apply** → **Confirm save**.
2. In **Channel routing**, pick the default server. Select the regular channel, a separate maintenance channel, or both. For a thread, look under **Threads in #parent**. Private threads require the bot to be a member.
3. For one-way relay or notifications alone, adjust **Player chat**. Review **Notifications** and choose **Apply** → **Confirm save**.

- Without the web UI: `chat_relay.discord_bot_token` and `chat_relay.default_channel_id` in the controller config.
- The Bot row and the controller log say what is missing: the intent, or a permission in a channel.
- The dropdowns need the Clusterio permission `chat_relay.channel.check`. See [Permissions](../README.md#permissions).
