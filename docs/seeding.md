<!-- Preserve links to the original examples page. -->
<a name="chat-relay-examples-and-docker-seeding"></a>

# Copy Chat Relay settings between clusters

Use a JSON file (a *seed*) to repeat a setup or move settings to a new
controller. For a single edit, [preview one setting](remote-administration.md#change-one-setting)
instead.

## Export and import settings

Export needs `core.instance.list` and read access to the controller and
instance configurations. Import also needs `core.instance.list` if the
file contains `instances`. To apply changes, grant [update access](../README.md#permissions)
for the configurations you edit.

**For a full rollback, back up the controller and instance configurations.**
Exports omit some defaults. Import leaves unlisted settings and plugin
events alone, so reimporting a previous export can leave new routes active.

1. On the source cluster, export to a **new file**. Keep it private because
   it can contain an invite. Omit the filename to print JSON to standard output.

   ```sh
   clusterioctl chat-relay export relay.json
   ```

2. Review the channel IDs and instance names. On the destination, use the
   [same Chat Relay version and an authenticated CLI](remote-administration.md).
   Export the destination settings for comparison, then preview the import.

   ```sh
   clusterioctl chat-relay export before.json
   clusterioctl --output json chat-relay import relay.json --dry-run
   ```

3. Inspect `changes`. If the list matches your intended edits, **apply**
   them once and repeat the preview. An empty list confirms that the settings
   included in the file match.

   ```sh
   clusterioctl --output json chat-relay import relay.json
   clusterioctl --output json chat-relay import relay.json --dry-run
   ```

The export covers [controller settings](../README.md#controller-config)
and [instance routing](../README.md#instance-config). The [bot token](remote-administration.md#change-the-bot-token),
[saved Discord commands](remote-administration.md#manage-a-saved-discord-command)
and [emoji registry](item-icons.md#docker-storage-and-recovery) are separate.

The CLI validates the file before writing. Each configuration saves separately.
If a later write fails, earlier changes remain. Fix the problem, preview again
and apply the remaining changes. Verify channel access once the bot connects.

## Import only selected settings

Both versions 1 and 2 accept partial files. Omitted settings keep their
current values. This example routes autosaves to a maintenance channel
and clears one instance’s routing overrides. Replace the sample IDs and
instance name before previewing.

```json
{
  "version": 2,
  "controller": {
    "default_channel_id": "123456789012345678",
    "default_maintenance_channel_id": "234567890123456789",
    "separate_maintenance_channel": true,
    "notify_autosaves": true,
    "maintenance_autosaves": true,
    "both_autosaves": false
  },
  "instances": [
    {"name": "Vulcanus", "settings": {"channel_id": null, "maintenance_channel_id": null}}
  ]
}
```

- Quote Discord IDs. Use JSON booleans for switches and `null` to clear
  optional text. For example, `"in_game_prefix": null` hides the label.
- Use a Clusterio instance name or numeric ID. When both are present, a
  unique name still works if the ID changed. Duplicate names need a matching
  ID. Missing or ambiguous instances fail validation. Instance templates are excluded.
- For notifications alone, turn off `factorio_to_discord` and `discord_to_factorio`.
- For maintenance-only autosaves, keep the maintenance channel and switches
  above. Set `default_server_id` to that channel’s server ID and set
  `default_channel_id` to `null`. [Check every instance](../README.md#separate-maintenance-channel).
  Clear both overrides to inherit these defaults. A regular override can
  keep chat active and `"off"` blocks maintenance too.
- [Plugin delivery choices](plugin-notifications.md#admin-controls) in
  `plugin_notifications` update only the events listed. Including
  `plugin_templates` replaces **all** plugin wording overrides. Use
  [events set](remote-administration.md#edit-one-plugin-event) to edit just one.

## Template overrides

For a built-in event, replace `notify_` with `template_` in its setting name.
Use `"template_player_joins": {"body": "Welcome {user}!"}` to keep the
shared layout. A plain string supplies the full message. Use `\n` for a line
break and `null` to restore the default. These edits leave delivery unchanged.

Exports use version 2 for template bodies, plugin template overrides and
newer settings such as disabled maps or transfer detection. Defaults for
`ping_maps` and `detect_transfers` are omitted. Set them explicitly to
restore them on another cluster. Older readers that only understand version
1 cannot import version 2. Back up the controller before downgrading.

## Docker

After the controller and named instances are ready, stream the file into
the container using `-` for standard input. Adapt the container name and
paths to your installation. This POSIX shell example **previews** the import.

```sh
docker exec -i surface-export-controller /clusterio/node_modules/.bin/clusterioctl \
  --config /clusterio/tokens/config-control.json --log-level error --output json \
  chat-relay import - --dry-run < relay.json
```

Remove `--dry-run` only after reviewing the affected settings.

## Check the item icon registry

After moving clusters, [check each instance’s catalog and Discord inventory](item-icons.md#check-the-catalog).
The diagnostic report includes an exit code for scripts.
