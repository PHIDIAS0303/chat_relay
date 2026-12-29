# Discord commands

Choose who can run a prepared Factorio command from Discord and which values they can supply.
New commands start **off**, with no audience. Discord administrators need a grant just like other members.

## Review a command

Open **Chat Relay → Commands**. Choose a name from the list or use the picker on a narrow page.
The summary shows whether the command is on in Discord, who can use it and which instances it can reach.
With more than ten commands you can search the list by name or description. The count appears at 45 of 50.

You need `chat_relay.commands.manage` and access to the Chat Relay page with `core.controller.get_config` and
`chat_relay.channel.check`. Without `core.instance.send_rcon` you can only review commands.

- **Edit access** changes the Discord server and who can use the command. Changing servers clears all grants.
  Switching back before saving restores the original choices. If Discord cannot list roles, you can still
  remove a role that has access. Choose **Save access** to apply the changes.
- **Edit command** changes the description, Factorio RCON command, parameters and instances.
  If you open **Edit access** here, **Done** returns to the draft. **Save command** saves it all together.
- For a saved command, **On in Discord** and **Off in Discord** save only the switch immediately. Other edits
  stay in the draft. If the switch is refused, check the refreshed state and click again if needed.
  For a new command the switch takes effect with **Save command**. **Delete…** asks before removing a command.

If you leave with unsaved edits, choose **Keep editing** or **Discard changes**.

If a save fails, Chat Relay checks the stored command. A notice tells you what another admin changed.
The draft keeps your edits and takes their changes everywhere else. The Discord server, **Allow all Discord
administrators**, roles and people form one group. If you both edited access, compare all four with
**Stored now** before saving again. Saving your role choices can also restore a grant they just removed.
The parameter list is another group, and the instances go with **Allow all at once**.

If your choices would replace another admin's changes, the warning stays until you match their choices
or finish editing. For a saved command, switching **On in Discord** or **Off in Discord** saves only that
setting. If they deleted the command, saving the draft again adds it back. If they added it back first,
review their changes before saving.

You can edit a command while it is off. If someone turns it off while you save a new description, it stays off.
Discord may still show your unsaved edit if Chat Relay could not restore the old listing. On retry, check the
command and its options on the named Discord server before choosing **Replace and save**, even if the descriptions match.

## Add a command

1. With the bot connected, select **Add command**. It starts off with no instances selected.
2. Enter the name, description and **Factorio RCON command**, or choose **Show who is online** to start with
   `/players online` if the name `/online` is free. The name cannot change after saving.
3. Add a parameter for each value people should supply. Choose at least one instance. With several, Discord asks for
   `server` automatically. **Allow all at once** adds **All servers** to the choices.
4. Choose the Discord server in **Edit access**. Chat Relay selects it for you only when the bot is on exactly
   one server. Select roles or people. Turn on **Allow all Discord administrators** only if everyone with
   Discord's **Administrator** permission should also have access. Choose **Done**.
5. Check the Discord preview and choose **Save command**. Saving registers the command even while it is off.
   If Discord refuses a new command, it is not saved.
6. In Discord, use **Server Settings → Integrations** to show the command to the intended people.
   When ready, switch the command on in Chat Relay.

Discord administrators can see a new command even without a grant. Chat Relay checks the switch and the
current audience before suggesting players or running the command. With **No one** selected, nobody can
run it from Discord. The bot does not need the Message Content intent for commands.

**Upgrading from a development build?** Saved commands keep their on/off setting, roles and people.
Older commands have no automatic administrator grant. Review any command that relied on one.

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

- The game runs commands as the server. Grant access only to people you trust to run that exact command.
  The dashboard's **Run…** action uses the operator's Clusterio permissions independently of Discord access.
- Only the person who used a command sees the answer. Long answers are cut.
- Each person can use three commands at once, then one every ten seconds.
- The controller's log has each use at the `audit` level, with the person, the server, the command and the start of the reply. It also has refused uses, and who saved or deleted a command. Of somebody who is too fast, it only says that.
- If the game does not answer, the command may still have run. Check before you repeat it.
- Turning a command off, deleting it or changing grants on the same server takes effect even when Discord is unreachable. A deleted command can stay visible there, but the bot does not answer it. Other changes count once Discord has taken them.
- After you rename a game server, save its commands again to show the new name in Discord.
- Commands are not part of a settings export, so an import cannot change what people can run.
- If you switch bots, save each command again. When a listing differs from the saved command, Chat Relay leaves it on Discord during a move or deletion. Check the original server if you see a removal warning.
- Another tool can use the same bot. Chat Relay answers only its own commands. Before it saves one, it looks at what the bot already has on that Discord server. If the name is in use for something else, you can choose another name or replace it. If the listing changes while you review it, check it again before replacing it.
