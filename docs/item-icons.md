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

Open **Chat Relay → Emojis**. The bot owns the emojis. A mod pack supplies the artwork,
so you can manage the inventory even before creating a game instance. When several
exports are available, **Artwork source** starts with the controller’s default pack
or the most recently updated export. Switching sources clears the current selection.
Different packs can map the same item to different artwork. Identical images share a slot.

Check the application ID, mod pack, export date and free slots. For a read-only report
on one instance’s effective pack, run [icons doctor](cli.md#icons-doctor).

Viewing the dashboard inventory requires `core.controller.get_config`,
`core.mod_pack.list` and `chat_relay.channel.check`. The instance-based CLI
report uses `core.instance.get_config` in place of `core.mod_pack.list`. To review and
sync icons, grant the operator `core.controller.update_config` and
`chat_relay.icons.manage`. The latter is disabled by default.

## Optional Clusterio Graphics

Chat Relay works with the ordinary Clusterio export alone. If you also enable the
`graphics` plugin on the controller and configure its export host, Chat Relay
automatically uses the catalog for each instance’s effective mod pack. Look for
**Graphics** next to the pack in **Emojis** or in `icons doctor` output.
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

Enable **Emojis → Show quality badges** and save to use synced variants
in chat. Omitted and normal qualities always use the base item. A tier is
never printed separately. Changing the switch makes no uploads. Standalone
badges from earlier builds remain on the application and are ignored.

## Recovery

Leaving the **Emojis** tab keeps the job running. Return to check progress or
choose **Stop after current icon**. After a stop or restart, review the same
selection again. Chat Relay reuses verified uploads.

| Symptom | What to do |
| --- | --- |
| An icon disappears from chat | Check the active pack and refresh the inventory. Review changed artwork or missing emojis again. |
| An upload result is uncertain | Check the Discord application inventory before retrying. A pending upload with no matching name can be reviewed as `retry`. |
| A row shows `conflict` | Inspect the existing emoji and registry. A matching name alone cannot establish ownership. |

Keep `chat-relay-icons-<applicationId>.json` in the controller database
directory on persistent storage. It contains the verified mappings and upload
journal. Stop the controller before backing up or restoring the file. After
restoring it, refresh against the same Discord application.

The controller checks active packs on Discord connection, after export or
pack changes, and every four minutes while connected. These checks never
upload, adopt, rename or delete emojis.
