# Manage Chat Relay with clusterioctl

Install the same Chat Relay build on the controller and the computer running `clusterioctl`. Use an authenticated Clusterio account with the [dashboard permissions](../README.md#permissions) for the operation. The controller checks those permissions on every request. The terminal needs no separate Discord bot token.

The examples use `--output json` so you can read the result from a script. Replace the example IDs with values returned by your controller. Treat exports, saved commands, grant lists and review values as private.

## Preview, apply and verify

1. Run `events set`, `commands save`, `commands delete`, `icons rename` or `icons remove` without `--apply`. Inspect the target and the proposed edit. This returns `applied: false` and a `review` value.
2. If you want that edit, repeat the same command with `--apply` and the exact review value. A changed target or a stale review requires another preview. Do not automate approval of a new preview after a failure.
3. Read the result back with the corresponding list or get command. If the connection drops, inspect the saved state and Discord before retrying. A write may have succeeded even if you missed the reply.

Emoji uploads have a separate [five-minute review](#add-emojis). The existing [settings commands](seeding.md) still write immediately. Pass `--dry-run` to preview `set` or `import`. The `token` command takes effect immediately.

## Choose a Discord destination

```sh
clusterioctl --output json chat-relay discord servers
clusterioctl --output json chat-relay discord channels 123456789012345678
clusterioctl --output json chat-relay discord roles 123456789012345678
clusterioctl --output json chat-relay discord people 123456789012345678 Ada
```

Use a username prefix or user ID for `people`. Server and channel lookup requires `chat_relay.channel.check`. Roles and people require `chat_relay.commands.manage`. If the bot cannot list a destination, the command fails. Never interpret that failure as an empty grant list.

## Edit one plugin event

```sh
clusterioctl --output json chat-relay events list
clusterioctl --output json chat-relay events set surface_export.platform_transfer_complete \
  --body '{ship_name} arrived at {destination_instance}' --route regular
```

Choose a key and its placeholders from `events list`. The example requires Surface Export to offer that event. The list includes plugin defaults, the shared layout, stored overrides and delivery. Previewing sends no test message. After reading the preview, put its `review` value in the shell variable `review` and run the same edit again.

```sh
clusterioctl --output json chat-relay events set surface_export.platform_transfer_complete \
  --body '{ship_name} arrived at {destination_instance}' --route regular --apply "$review"
clusterioctl --output json chat-relay events list
```

- `--body` puts the message inside the shared layout. `--full` supplies the whole message. `--reset` restores the plugin's default wording. Choose at most one.
- `--route` accepts `off`, `regular`, `maintenance` or `both`. The last two require separate maintenance channels. Omit `--route` to leave delivery as it is. Use it alone to keep the wording.
- Edits to other plugin events survive. If the event definition, saved wording, layout or route has changed, inspect the new preview before applying.

## Add emojis

```sh
clusterioctl --output json chat-relay icons packs
clusterioctl --output json chat-relay icons list --pack 42
clusterioctl --output json chat-relay icons add item:iron-plate item:copper-plate \
  --pack 42 --application 234567890123456789
```

Use the pack ID, `applicationId` and `selector` values from your own inventory. Choose rows marked `addable`. An empty pack list means no usable catalog is available. Check the [Asset Library setup](../README.md) and try the list again once the pack is ready.

Omitting `--server` targets the bot application. For a server, include the same `--server 123456789012345678` on `list` and `add`. Check the application, server, pack, selected objects, actions, creates and available slots in the preview. Check final emoji names in `icons list` after the upload. Several objects may share one emoji. Chat Relay links matching artwork in the pack automatically.

`icons add` creates a review without uploading anything. It replaces the previous upload review for your account, including one from the dashboard. Copy its `review` ID into `review` and use the same account within five minutes.

```sh
clusterioctl --output json chat-relay icons apply "$review"
clusterioctl --output json chat-relay icons job --expect "$review"
```

An accepted job can still fail. Poll `icons job --expect "$review"` until its state is `complete`, `failed` or `cancelled`. Without `--expect` the result is the latest job for that account, including jobs started on the dashboard. A missing or different job ID leaves the outcome unknown. To stop a running job, use `icons job --cancel "$review"` with that exact job ID. Cancellation acts between uploads. Already created emojis remain. Check `job.created` and inspect Discord before trying again. After a controller restart the job and review are lost.

After a partial failure, an uploaded image can still appear as new because the links are saved at the end. Keep the original selectors. Check `icons list` and preview the remaining selection with `icons add` on the same destination. An action of `reuse` means Chat Relay can use an existing emoji. Review `retry` actions carefully before applying. Never repeat a write automatically after a lost reply.

## Remove or rename an emoji

**Removal permanently deletes the emoji from Discord.** Check the emoji ID, name, linked objects in this pack and the total impact across packs. Re-adding an emoji creates a new Discord ID. Use the same `--server` on each command when working on a server.

```sh
clusterioctl --output json chat-relay icons remove 345678901234567890 \
  --pack 42 --application 234567890123456789
clusterioctl --output json chat-relay icons external
clusterioctl --output json chat-relay icons rename 456789012345678901 new_name \
  --application 234567890123456789
clusterioctl --output json chat-relay icons remove 456789012345678901 \
  --external --application 234567890123456789
```

These examples only preview the edits. Choose `--pack` for a registered emoji or `--external` for one listed by `icons external`. Only editable external emojis can be renamed individually. Adding, removing and renaming have separate permission checks.

## Manage a saved Discord command

```sh
clusterioctl --output json chat-relay commands list
clusterioctl --output json chat-relay commands get online > online.json
clusterioctl --output json chat-relay commands save online online.json
clusterioctl --output json chat-relay commands delete online
```

The leading slash is optional. Keep it for names that start with a hyphen, such as `commands get /--help`. Edit the JSON from `get` or create one definition in a new file. Use `-` in place of the filename to read the same JSON from standard input. Preserve Discord IDs as strings and Clusterio instance IDs as numbers.

The example below starts disabled with no audience. Set `enabled` to `true` and choose Discord roles or people to let them request the connected player list on instance 1. Set `allowDiscordAdmins` to `true` only to grant access to every Discord administrator on that server. A save replaces the whole definition. Both switches default to `false` when omitted.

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

See [Discord commands](discord-commands.md) for permissions, parameters and access rules. Reading definitions requires `chat_relay.commands.manage`. Saving and deleting also require `core.instance.send_rcon`. Applying a save can register the command on Discord. It never runs the command in Factorio.

Review the application ID, command definition and grants. A bot reconnect or controller restart invalidates the review. During a reconnect you can still read definitions. When removing or moving a command, the terminal checks the saved name, description, options and default permissions against the Discord registration. An identical definition from another tool can look like ours. Check the registration before proceeding if you share a bot.

A conflicting Discord name returns a nonzero exit status with `applied: false`, the existing description in `taken` and a `replace` value. If you deliberately want to replace it, repeat the reviewed save with both `--apply "$review"` and `--replace "$replace"`. The approval covers that registration, including its Discord ID and version. Recheck any new conflict. If `applied: true` comes with a `note` and a nonzero exit status, the definition changed on the controller and Discord still needs attention. Read the note and verify both sides before taking further action.

See the [CLI reference](cli.md) for every flag.
