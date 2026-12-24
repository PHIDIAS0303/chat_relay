# Discord commands

Discord admins, and the people you choose, can run prepared commands in a game. You write the whole command. They pick it in Discord and can only fill in the values you left open.

## Add a command

You need the Clusterio permissions `chat_relay.commands.manage` and `core.instance.send_rcon`, and access to the Chat Relay page with `core.controller.get_config` and `chat_relay.channel.check`. The bot has to be connected.

1. Open **Chat Relay → Commands → Add command**.
2. Enter a name, a description and the game command, such as `/players online`.
3. Choose the game servers. With **Offer “All servers”**, people can also run it on all of them at once and get one answer with a line for each. Then choose the Discord server, and the roles or people who can use it. Admins of that Discord server always can.
4. **Save**. If Discord refuses the command, it is not saved.
5. At first, only Discord admins see it. To show it to others, open **Server Settings → Integrations** in Discord and choose your bot.

Step 5 only decides who sees the command. Chat Relay checks the roles and people from step 3 at every use, so losing a role counts at once.

The bot does not need the Message Content intent for commands.

## Try a command

**Run now** runs a saved command from the dashboard and shows the game's reply, also while the command is turned off in Discord. It needs the same permissions as saving one. Clusterio sends it to the game directly, so it does not test the roles, and it is not in Chat Relay's log.

## Values

| In the command | What people can enter |
| --- | --- |
| `{player}` | One player name: letters, digits, `_`, `.` and `-` |
| `{number}` | A whole number |

For example, `/whitelist add {player}`. A command that runs Lua, such as `/sc`, cannot take values. Other plugins can have commands that run Lua under other names. Do not use values in those either.

## What to know

- The game runs the command as the server. The game and other plugins do not check who asked, so the only protection is who can use it: the roles and people you choose, and everybody with Discord's **Administrator** permission on that server.
- Only the person who used a command sees the answer. Long answers are cut.
- Each person can use three commands at once, then one every ten seconds.
- The controller's log has each use at the `audit` level, with the person, the server, the command and the start of the reply. It also has refused uses, and who saved or deleted a command. Of somebody who is too fast, it only says that.
- If the game does not answer, the command may still have run. Check before you repeat it.
- Turning a command off, deleting it, and changing its roles or people count at once, also while Discord cannot be reached. A deleted command can stay visible there, but the bot does not answer it. Other changes count once Discord has taken them.
- After you rename a game server, save its commands again to show the new name in Discord.
- Commands are not part of a settings export, so an import cannot change what people can run.
- If you replace the bot with another one, save each command again.
- Another tool can use the same bot. Chat Relay answers only its own commands. If you save one with the same name as a command of the other tool on that Discord server, it replaces that one.
