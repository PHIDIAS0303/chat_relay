# Manage Chat Relay with clusterioctl

Install the same Chat Relay version on the controller and on the computer
running `clusterioctl`. Use your authenticated Clusterio account with the
[permissions for the task](../README.md#permissions). The CLI uses the
controller’s Discord connection.

Run `clusterioctl chat-relay --help` to check that the plugin is registered.
The examples use a POSIX shell and `--output json`. Replace sample IDs with
values from your cluster. Keep exports, grants and review values private.

## Preview, apply and verify

Try a change to the label that appears before Discord messages in Factorio.
This first command only lists the settings that would change.

```sh
clusterioctl --output json chat-relay set in-game-prefix '[crew]' --dry-run
```

Look for `"dryRun": true` and `controller/chat_relay.in_game_prefix` in
`changes`. An empty list means the label already matches. To **save** the
label, repeat the command without `--dry-run`. Run the preview again to
check that `changes` is now empty.

| Task | First step | When it writes |
| --- | --- | --- |
| Change a setting or [import a settings file](seeding.md) | Use `--dry-run` | `set` and `import` write immediately without it |
| [Edit an event](#edit-one-plugin-event), [save or delete a command](#manage-a-saved-discord-command), [rename or remove an emoji](#remove-or-rename-an-emoji) | Omit `--apply` | Repeat the same edit with `--apply` and the returned `review` value |
| [Upload emojis](#add-emojis) | `icons add` | `icons apply` starts the reviewed job |
| [Migrate app emoji names](item-icons.md#rename-existing-app-icons) | `icons names` | Add `--apply` without a review value |
| [Set or clear the bot token](#change-the-bot-token) | Check the target controller | `token` writes immediately |

If a review expires or the target changes, inspect a fresh preview. After
a lost reply, check the saved state and Discord before retrying. The write
may already have succeeded.

## Change one setting

Use the [controller](../README.md#controller-config) or
[instance](../README.md#instance-config) field name without `chat_relay.`.
Hyphens and underscores both work. These are independent previews.

```sh
clusterioctl --output json chat-relay set notify-autosaves on --dry-run
clusterioctl --output json chat-relay set template-player-joins 'body:Welcome {user}!' --dry-run
clusterioctl --output json chat-relay set channel-id clear --instance "Dev One" --dry-run
```

- Use `on` or `off` for switches. [Pings](../README.md#chat-lines) accept
  `off`, `as-typed` or `coordinates` for `ping-coordinates`.
- For an event template, `body:` keeps the shared layout. A plain value
  replaces the entire message. Use `clear` to restore the default.
- `set --instance` needs `core.instance.list` for both names and IDs.
  Digits always select an ID, even in quotes. If an instance has a numeric
  name, use its ID and check the number in `changes` before saving.
- Clearing `channel-id` restores inheritance. Setting it to `off` disables
  the relay for that instance.

## Change the bot token

`clusterioctl chat-relay token --file /run/secrets/discord_token` reads
a token from a file. Use `--file -` for standard input. Keep the token
out of the command line. `clusterioctl chat-relay token --clear`
disconnects the bot. Neither operation has a preview.

## Choose a Discord destination

List the servers the bot has joined, then use a server ID to find channels,
threads, roles or people. For `people`, use a username prefix or user ID.

```sh
clusterioctl --output json chat-relay discord servers
clusterioctl --output json chat-relay discord channels 123456789012345678
clusterioctl --output json chat-relay discord roles 123456789012345678
clusterioctl --output json chat-relay discord people 123456789012345678 Ada
```

Servers and channels require `chat_relay.channel.check`. Roles and people
require `chat_relay.commands.manage`. If a lookup fails, check the bot’s
connection and access before changing grants.

## Edit one plugin event

Run the first command to find an event key and its fields. The second
previews a change for a cluster with Surface Export’s platform transfer event.

```sh
clusterioctl --output json chat-relay events list
clusterioctl --output json chat-relay events set surface_export.platform_transfer_complete \
  --body '{ship_name} arrived at {destination_instance}' --route regular
```

- Choose one of `--body` (inside the shared layout), `--full` (whole message)
  or `--reset` (plugin default). Omit all three to keep the wording.
- `--route` accepts `off`, `regular`, `maintenance` or `both`. The last two
  require separate maintenance channels. Omit it to keep the destination.

Compare `before` and `after`. The preview returns `"applied": false` and sends
no message. To **save**, copy its `review` value into a shell variable
(`review='…'`), repeat the edit and check the event again.

```sh
clusterioctl --output json chat-relay events set surface_export.platform_transfer_complete \
  --body '{ship_name} arrived at {destination_instance}' --route regular --apply "$review"
clusterioctl --output json chat-relay events list
```

## Add emojis

Choose a pack from `icons packs`. If it returns an empty list, check the
[Asset Library setup](item-icons.md#set-up-the-asset-library).
Use the pack ID to list the bot app’s inventory. For server emojis, add
the same `--server 123456789012345678` to both `list` and `add`.

```sh
clusterioctl --output json chat-relay icons packs
clusterioctl --output json chat-relay icons list --pack 42
```

Use the returned `applicationId` and the `selector` of each row marked
`addable`. This **preview** replaces your previous upload review, including
one from the dashboard.

```sh
clusterioctl --output json chat-relay icons add item:iron-plate item:copper-plate \
  --pack 42 --application 234567890123456789
```

Check the app, server, pack, actions, new emoji count and free slots.
Several items can share one emoji. To **start the upload**, put the
`review` ID in a shell variable (`upload='…'`) and use the same account
within five minutes.

```sh
clusterioctl --output json chat-relay icons apply "$upload"
clusterioctl --output json chat-relay icons job --expect "$upload"
```

- Repeat the job check until `job.state` is `complete`, `failed` or
  `cancelled`. Without `--expect`, you get your latest job, which may
  have started on the dashboard. A controller restart clears jobs and reviews.
- To stop between uploads, use `icons job --cancel "$upload"`. Created
  emojis remain. Check `job.created`, Discord and `icons list`.
- After an interruption, some links may still be missing. Preview the
  remaining selectors on the same destination. Inspect `reuse` and
  `retry` actions before starting another upload.

## Remove or rename an emoji

These commands only **preview** changes. Use `--pack` for a linked emoji.
Use `--external` for one listed by `icons external`. Only editable external
emojis can be renamed individually. For server emojis, include the same
`--server` on each command.

```sh
clusterioctl --output json chat-relay icons remove 345678901234567890 \
  --pack 42 --application 234567890123456789
clusterioctl --output json chat-relay icons external
clusterioctl --output json chat-relay icons rename 456789012345678901 new_name \
  --application 234567890123456789
clusterioctl --output json chat-relay icons remove 456789012345678901 \
  --external --application 234567890123456789
```

**Applying a removal permanently deletes the emoji from Discord.** Check
the ID, name and impact across packs before [applying the review](#preview-apply-and-verify).
Re-adding an emoji creates a new Discord ID.

## Manage a saved Discord command

List the saved commands. If `/online` exists, read its definition and save a
private copy as `online.json`. Keep the slash for names starting with a
hyphen, such as `/--help`.

```sh
clusterioctl --output json chat-relay commands list
clusterioctl --output json chat-relay commands get online
```

To create a new command, start with this `online.json`. Replace the Discord
server ID (a string) and the Clusterio instance ID (a number).

```json
{
  "enabled": false,
  "allowDiscordAdmins": false,
  "guild": "123456789012345678",
  "description": "Show connected players",
  "run": "/players online",
  "servers": [1],
  "allServers": false,
  "parameters": [],
  "roles": [],
  "people": []
}
```

The example starts disabled with no audience. A save replaces the entire
definition. Both switches default to `false` if omitted. Choose [Discord
roles or people](discord-commands.md#add-a-command) before enabling it.
`allowDiscordAdmins` grants access to every Discord administrator on that server.

```sh
clusterioctl --output json chat-relay commands save online online.json
```

Use `-` for standard input. To preview deletion of an existing command,
run `clusterioctl --output json chat-relay commands delete online`.
Review the app, definition and grants before [applying either edit](#preview-apply-and-verify).
Saving a new command registers it on Discord **even when disabled**.
Chat Relay blocks its use while disabled. Saving never runs it in Factorio.

Reading requires `chat_relay.commands.manage`. Saving and deleting also
require `core.instance.send_rcon`. A reconnect invalidates the review.
When sharing a bot, verify who owns an identical Discord registration.

| Nonzero exit with… | What to do |
| --- | --- |
| `applied: false` and `taken` | Check the conflicting Discord command. To deliberately replace that registration, repeat the save with both `--apply "$review"` and `--replace "$replace"` using the matching preview and conflict values. |
| `applied: true` and `note` | The controller saved the change. Read the note and verify Discord before taking further action. |

See the [CLI reference](cli.md) for all arguments and flags.
