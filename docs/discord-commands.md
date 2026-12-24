# Discord commands

Discord admins, and the people you choose, can run prepared commands in a game. You write the command and choose what people can fill in.

## Review a command

Open **Chat Relay → Commands**. Choose a name from the list or use the picker on a narrow page.
The summary shows whether the command is on in Discord, who can use it and which instances it can reach.
With more than ten commands you can search the list by name or description. The count appears at 45 of 50.

You need `chat_relay.commands.manage` and access to the Chat Relay page with `core.controller.get_config` and
`chat_relay.channel.check`. Without `core.instance.send_rcon` you can only review commands.

- **Edit access** changes the Discord server, roles and people. Changing servers clears the roles and people.
  Switching back before saving restores the original choices. If Discord cannot list roles, you can still
  remove a role that has access. Choose **Save access** to apply the changes.
- **Edit command** changes the description, Factorio RCON command, parameters and instances.
  If you open **Edit access** here, **Done** returns to the draft. **Save command** saves it all together.
- For a saved command, **On in Discord** and **Off in Discord** save only the switch immediately. Other edits
  stay in the draft. If the switch is refused, check the refreshed state and click again if needed.
  For a new command the switch takes effect with **Save command**. **Delete…** asks before removing a command.

If you leave with unsaved edits, choose **Keep editing** or **Discard changes**.

If a save fails, Chat Relay checks the stored command. A notice tells you what another admin changed.
The draft keeps your edits and takes their changes everywhere else. The Discord server, roles and people
go together. The parameter list is another group, and the instances go with **Allow all at once**.
If your choices would replace another admin's changes, the warning stays until you match their choices
or finish editing. Changing the switch saves only the switch. If they deleted the command, saving the
draft again adds it back. If they added it back first, review their changes before saving.

## Add a command

1. With the bot connected, select **Add command**. A new command starts with Discord admins only and no instances.
2. Enter the name, description and **Factorio RCON command**, or choose **Show who is online** to start with
   `/players online` if the name `/online` is free. The name cannot change after saving.
3. Add a parameter for each value people should supply. Choose at least one instance. With several, Discord asks for
   `server` automatically. **Allow all at once** adds **All servers** to the choices.
4. Choose the Discord server in **Edit access**. Chat Relay selects it for you only when the bot is on exactly
   one server. Admins on that server always have access. Add any other roles or people, then choose **Done**.
5. Check the Discord preview and choose **Save command**. If Discord refuses a new command, it is not saved.
6. At first, only Discord admins see the command. To show it to others, open **Server Settings → Integrations**
   in Discord and choose your bot.

Step 6 only decides who sees the command. Chat Relay checks access at every use, so losing a role counts at once.
The bot does not need the Message Content intent for commands.

## Try a command

Choose **Run…**, select one running instance and fill in any parameters.
Review the line and choose **Run now** to see the reply.
Clusterio sends it directly to the game, even while the command is off in Discord. This bypasses Discord access
checks and does not appear in Chat Relay's log. If a reply is missing, check the game before trying again.

## Parameters

Parameters are what people fill in. The game gets the values after the command, in the order shown. In Discord, people see each one by its name. For example, `/kick` with the parameter `player` is `/kick player:Ada` in Discord, and the game runs `/kick Ada`.

| Type | What people can enter |
| --- | --- |
| Player | One player name: letters, digits, `_`, `.` and `-`. Discord suggests who is online and where, and then others who have played on these servers. Any other name works too |
| Text | One word with the same letters and signs |
| Number | A whole number |

A command that runs Lua, such as `/sc`, cannot have parameters. Other plugins can have commands that run Lua under other names. Do not add parameters to those either.

## People

People are listed with their Discord user ID and username. Access goes by the ID. Chat Relay never uses nicknames or display names here, because anybody can take those of somebody else. You can search by username or ID, and only add somebody who is on that Discord server. Whoever leaves stays in the list, marked, until you remove them.

## What to know

- The game runs the command as the server. The game and other plugins do not check who asked, so the only protection is who can use it: the roles and people you choose, and everybody with Discord's **Administrator** permission on that server.
- Only the person who used a command sees the answer. Long answers are cut.
- Each person can use three commands at once, then one every ten seconds.
- The controller's log has each use at the `audit` level, with the person, the server, the command and the start of the reply. It also has refused uses, and who saved or deleted a command. Of somebody who is too fast, it only says that.
- If the game does not answer, the command may still have run. Check before you repeat it.
- Turning a command off, deleting it, and changing its roles or people count at once, also while Discord cannot be reached. A deleted command can stay visible there, but the bot does not answer it. Other changes count once Discord has taken them.
- After you rename a game server, save its commands again to show the new name in Discord.
- Commands are not part of a settings export, so an import cannot change what people can run.
- If you replace the bot with another one, save each command again. Do not delete one there whose name the new bot uses for something else, because Discord deletes by name.
- Another tool can use the same bot. Chat Relay answers only its own commands. Before it saves one, it looks at what the bot already has on that Discord server. If the name is in use for something else, you can choose another name or replace it.
