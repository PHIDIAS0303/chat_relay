# Chat Relay examples and Docker seeding

Install the plugin on the controller and the machine running `clusterioctl`. Use the normal plugin list and an authenticated ctl config. Run `clusterioctl chat-relay --help` to check registration. See the [CLI reference](cli.md) for commands and arguments.

For Discord lookups, plugin events, emojis and saved commands, see [remote administration](remote-administration.md). These edits preview by default. Use `--dry-run` to preview the `set` and `import` commands below.

Use the [settings table](../README.md) without the `chat_relay.` prefix. Hyphens and underscores both work. Use `on` or `off` for booleans and `clear` to reset a text field. Channel IDs stay strings. Clearing an instance channel restores inheritance. Setting it to `off` disables the instance.

```sh
clusterioctl chat-relay set notify-autosaves on --dry-run
clusterioctl chat-relay set in-game-prefix '[Discord]'
clusterioctl chat-relay set ping-coordinates off
clusterioctl chat-relay set message-template '[{instance_name}] {utctime:T} UTC {content}'
clusterioctl chat-relay set template-research-finished '[{instance_name}] **{content}**'
clusterioctl chat-relay set player-chat-template '[{host_name}] **{user}** > {content}'
clusterioctl chat-relay set channel-id clear --instance "Dev One"
clusterioctl chat-relay set maintenance-channel-id 123456789012345678 --instance "Dev Two"
clusterioctl chat-relay export relay.json
clusterioctl chat-relay import relay.json --dry-run
clusterioctl chat-relay import relay.json
```

Use `set ping-coordinates off` to remove valid GPS tags and skip ping-only lines. Use `as-typed` to keep the original tags or `coordinates` to display readable locations. Coordinates include [Atlas maps](atlas.md) automatically when authorized. The legacy `map-preview` value works the same way. Use `set ping-maps off` to keep coordinates without requesting maps. An export with maps disabled uses version 2 and includes `"ping_maps": false`. The default is omitted. Use `set ping-maps on` to re-enable maps. Older boolean configs and exports migrate from `true` to `coordinates` and `false` to `as-typed`. If a script used `off` to keep raw tags, change it to `as-typed`.

Use up to 10 plain-text characters, including brackets. Use `set in-game-prefix clear` to hide the Discord label in Factorio, or `set in-game-prefix '[discord]'` to restore the default. In JSON, `null` hides the label. Omitting the key leaves the current setting alone.

Remove `set show-quality-badges` and `set show-research-icons` from setup scripts.
Items use the base icon for every quality. Research announcements include the technology
icon when available. Imports skip both retired fields and new exports omit them.

## Check the item icon registry

```sh
clusterioctl chat-relay icons doctor --instance 1782368304
clusterioctl chat-relay icons doctor --instance 1782368304 --json
```

Replace the example with your numeric instance ID. This read-only check needs
`core.controller.get_config`, `core.instance.get_config` and `chat_relay.channel.check`.
It checks the instance's effective pack against the connected application's inventory.
The export timestamp comes from the pack manifest. Unknown values are `null` in JSON.
The JSON report includes prototype rows and sprite coordinates, without tokens or image bytes.

| Exit | Meaning | Next step |
| --- | --- | --- |
| 0 | Inventory and export are usable. New and unused entries alone are informational. | Select icons to sync in **Chat Relay → Emojis**. |
| 1 | Partial export, changed or missing binding, unresolved upload, conflict or insufficient slots for full coverage. | Follow the report's guidance. A smaller selection may still fit. |
| 2 | No usable export, disconnected bot, unreadable registry or inaccessible inventory. | Check the instance ID, export, connection and access, then retry. |

These codes apply when the controller returns a diagnostic report. Clusterio can also fail before
a report is available. See [item icons](item-icons.md) for sync and recovery instructions.

## Template overrides

Use `clusterioctl chat-relay set template-player-joins 'body:Welcome {user}!'` for a message inside the shared layout. A plain value sets a full message. Use `clear` to restore inheritance. Use `set detect-transfers off` to announce joins and leaves immediately.

A seed can use `"template_player_joins": {"body": "Welcome {user}!"}` or a plain string for a full message. Use the dashboard or the Chat Relay CLI so the mode and text are stored together. Version 2 exports include wrapped messages, plugin overrides or nondefault transfer options. Version 1 seeds still import. Default transfer options and empty new fields are omitted, so importing does not reset those settings on another installation. Set `detect_transfers` explicitly and use `null` to clear unwanted overrides when moving between clusters.

Use the same version on the controller, hosts and CLI. Before downgrading, back up the controller and export settings with the current CLI. Older readers cannot import version 2. Convert custom bodies to full messages or clear them before rolling back. An older relay will fall back to the shared template for an encoded body.

## Export and import settings

**Export** writes a new file or prints JSON to stdout if the file is omitted. Keep it private because it can include an invite. The bot token is excluded. To rotate it, use `clusterioctl chat-relay token --file /run/secrets/discord_token` or pass `--file -` to read stdin. Use `clusterioctl chat-relay token --clear` to disconnect.

For notifications alone, set `factorio_to_discord` and `discord_to_factorio` to false. For maintenance without a regular channel, set `default_server_id` and `default_maintenance_channel_id` to quoted Discord IDs, clear `default_channel_id` and enable separate maintenance. Set `maintenance_*` to true for each maintenance event. Set its matching `both_*` flag to true to also post to regular when available.

For each built-in notification, replace the `notify_` prefix with `template_` to set its message format. For example, `template_player_joins` and `template_player_leaves` are independent. Use `clear` in the CLI or `null` in a seed to restore the shared template. These fields leave the enable and maintenance switches untouched.

**Import** accepts a full export or a partial version 1 document. Omitted settings are unchanged. In `plugin_notifications`, so is every plugin event that the seed does not mention. To turn one off, list it with `"enabled": false`. `chat-relay set plugin-notifications clear` forgets every saved choice, and each event then follows its plugin's default. `plugin_templates` is one setting, so a seed that includes it replaces the wording of all plugin events. Use JSON booleans, quoted IDs and `null` to clear optional text fields. Use `\n` inside a JSON message template for a line break. Resolve an instance by name or ID. When both are present, a unique name allows the ID to change across deployments. Unknown and ambiguous names fail validation. Instance templates are excluded.

```json
{
  "version": 1,
  "controller": {
    "default_channel_id": "123456789012345678",
    "in_game_prefix": "[Discord]",
    "ping_coordinates": "coordinates",
    "message_template": "{utctime} UTC - {datetime}\n[{instance_name}] {content}",
    "default_maintenance_channel_id": "234567890123456789",
    "separate_maintenance_channel": true,
    "maintenance_instance_status": true,
    "maintenance_host_connections": true,
    "maintenance_autosaves": true,
    "notify_autosaves": false
  },
  "instances": [
    {"name": "Dev One", "settings": {"channel_id": null, "maintenance_channel_id": null}}
  ]
}
```

Docker
------

After the controller is ready and the named instances exist, run the import from a startup job. This example streams the file into the local development container. Adapt the container name and config path to your deployment.

```sh
docker exec -i surface-export-controller /clusterio/node_modules/.bin/clusterioctl \
  --config /clusterio/tokens/config-control.json --log-level error --output json \
  chat-relay import - < relay.json
```

Use `--dry-run` to list the keys that would change. Input validation runs before any write. Discord access and server membership are checked by the running relay, so a seed can be loaded before the bot connects. Each configuration is committed separately. If a later write fails, fix the error and rerun the import. Unchanged settings are skipped.
