# Sync Factorio icons to Discord

Chat Relay shows at most one icon per item or planet. For example,
`[item=processing-unit,quality=legendary]` reads “Processing unit” with a
small badge in the lower left of the item icon when that variant is enabled
and verified. Otherwise the base icon or plain name appears.
See [examples in Discord Web](discord-visual-review.md#inline-icons).

Uploads persist on the Discord application. All servers and clusters using
that bot share its capacity. Choose one controller to manage uploads and
check that you can share the artwork, especially for modded packs.

## Check the export

Open **Chat Relay → Manage bot → Item icons** and choose an instance.
Check the application ID, mod pack, export date and free slots. You can also
run [icons doctor](cli.md#icons-doctor) for a read-only report.

Viewing the inventory requires `core.controller.get_config`,
`core.instance.get_config` and `chat_relay.channel.check`. To review and
sync icons, grant the operator `core.controller.update_config` and
`chat_relay.icons.manage`. The latter is disabled by default.

## Optional Clusterio Graphics

Chat Relay works with the ordinary Clusterio export alone. If you also enable the
`graphics` plugin on the controller and configure its export host, Chat Relay
automatically uses the catalog for each instance’s effective mod pack. Look for
**Graphics** next to the pack in **Item icons** or in `icons doctor` output.
The lightweight `@solarcloud7/graphics-catalog` library installs with Chat Relay.
It handles shared icon names, pixel digests and legacy crops. You only need the
separate Graphics plugin and export host to produce higher-resolution catalogs.

Graphics builds its own catalog when a pack changes. Opening the dashboard,
reading chat and reviewing emojis never start a build. Chat Relay reads item,
quality, location, achievement and technology art by name. It keeps Clusterio’s
localized names. While a catalog is unavailable, or if an icon is missing, it
uses the same pack’s ordinary tile when available. Messages still work as text.

The dashboard requests 32 px previews of visible entries. Discord uploads use
the original tile up to 128 px, with a lower-left badge for a selected quality.
For example, a 128 px planet can use its full detail and a 56 px item scales
to fit. The controller keeps the catalog files private.

In this Discord Web example, both sets of emojis take up the same space in
chat. The standard export used 32 px source images. Graphics supplied 128 px
art for the two planets and 64 px art for the three items. Open the
[full-size comparison](images/discord-emoji-detail.png) to see the difference
in the coastlines on Nauvis and the lava on Vulcanus.

![Discord Web showing the same five emojis before and after enabling Graphics, with both sets enlarged below](images/discord-emoji-comparison.jpg)

**Review changes before uploading.** Enabling Graphics can change the artwork
and the number of emoji slots needed. Changed mappings show text until an
operator approves the new icons. An identical image can reuse a verified emoji
even if the sheets were repacked. Publication refreshes the inventory without
uploading or deleting anything. If the catalog changes during a review, choose
**Refresh** and review the new selection.

## Review and sync

1. Select individual icons or use **Select pilot** to try Iron plate and
   Processing unit when available. **Text only** previews the fallback
   without changing live messages.
2. For a larger batch, choose a category and use **Select all**. This
   replaces your selection with every eligible entry in that category,
   including rows hidden by search. Review up to 2,000 entries at a time.
3. Choose **Review selection**. Check the application, pack, uploads,
   reused images and remaining slots. Identical images share one slot.
   Go back and remove blocked entries or reduce the batch if it exceeds capacity.
4. Choose **Confirm sync** to start the uploads. A review expires after five
   minutes. If the bot, pack, registry or inventory changes, review again.
5. Choose **Refresh** to verify the mappings. Synced items and locations
   appear automatically.

## Optional quality variants

Choose **Item quality** before selecting items. Pick a tier, then select just
the items you need. Each distinct combined image takes one application slot.
**Select all items** covers only the current tier. It can use hundreds of slots.
Locations are unaffected. Review the combined images and confirm the upload.

Enable **Notifications → Show quality badges** and save to use synced variants
in chat. Omitted and normal qualities always use the base item. A tier is
never printed separately. Changing the switch makes no uploads. Standalone
badges from earlier builds remain on the application and are ignored.

## Recovery

Closing the dialog leaves the job running. Reopen it to check progress or
choose **Stop after current icon**. After a stop or restart, review the same
selection again. Chat Relay reuses verified uploads.

| Symptom | What to do |
| --- | --- |
| An icon disappears from chat | Check the active pack and refresh the inventory. Review changed artwork or missing emojis again. |
| An upload result is uncertain | Check the Discord application inventory before retrying. A pending upload with no matching name can be reviewed as `retry`. |
| A row shows `conflict` | Inspect the existing emoji and registry. A matching name alone cannot establish ownership. |

## Docker storage and recovery

The controller keeps one `chat-relay-icons-<applicationId>.json` in
`controller.database_directory` per bot. This private journal holds upload
intents, Discord emoji IDs and mod pack bindings. Portable settings exports
omit it and the bot identity. Settings imports never provision emojis.

Keep the controller's existing data volume. For the Clusterio Docker layout
with the database at `/clusterio/data/database`, the controller service and
top-level volume declaration look like this.

```yaml
services:
  controller:
    volumes:
      - controller-data:/clusterio/data
volumes:
  controller-data:
```

Use the same Compose project and volume when replacing the container.
Pointing at a fresh volume hides the old database. Avoid `down -v` on
the real stack. Give only the controller write access. Its runtime user
(`clusterio` in this image) needs to create and rename files in the directory.
The journal is written with mode `0600`. Mount the directory so atomic
replacement works. Only one controller may write the journal.

1. Finish or stop any sync and stop the controller. Back up the database
   volume including all journals, preserving ownership and permissions.
   Keep matching static exports or regenerate them for the same packs.
2. For a restore, keep a copy of the current volume first. With the
   controller stopped, restore the backup to the original mount. Keep
   application IDs and filenames unchanged. Remote uploads survive a restore.
3. Start the replacement with the same bot and run **Item icons → Refresh**
   or `icons doctor`. Check the pack and pending rows before approving any
   new uploads. A different application starts with separate mappings.

The controller checks active packs on Discord connection, after export or
pack changes, and every four minutes while connected. These checks never
upload, adopt, rename or delete emojis. To turn off automatic reconciliation,
set `CHAT_RELAY_ICON_RECONCILE=false` on the controller and restart it.
Manual checks and approved sync still work. With automatic checks disabled,
icons fall back to text when the five-minute verification cache expires.
