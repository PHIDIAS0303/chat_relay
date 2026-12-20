# Sync Factorio icons to Discord

Chat Relay shows at most one icon per item or planet. For example,
`[item=processing-unit,quality=legendary]` reads “Processing unit” with a
small badge in the lower left of the item icon when that variant is verified.
Otherwise the base icon or plain name appears.
See [examples in Discord Web](discord-visual-review.md#inline-icons).

## Choose a destination

Open **Chat Relay → Emojis**. The free slot count follows **Destination**.

- **App** is the default. All games using that bot share its application emoji slots.
- **Server** adds emojis for everyone on the selected Discord server. These use
  the server’s static emoji slots. You can upload directly from the mod pack
  even if the app has no slots left.

Uploads persist. Choose one controller to manage them and check that you can
share the artwork, especially for modded packs. The relay checks the receiving
server first, then the app, for each requested variant. It uses the base icon
only if neither has the requested quality. Existing emojis are never adopted
by name, overwritten or deleted.

## Check the export

A mod pack supplies the artwork. You can use an existing export even before
creating a game instance. When several
exports are available, **Artwork source** starts with the controller’s default pack
or the most recently updated export. Switching sources or destinations clears
the selection and review. Different packs can map the same item to different
artwork. Identical images share a slot within each destination.

Check the app or server ID, mod pack, export date and free slots. For a read-only report
on one instance’s effective pack and the app inventory, run [icons doctor](cli.md#icons-doctor).

Viewing the dashboard inventory requires `core.controller.get_config`,
`core.mod_pack.list` and `chat_relay.channel.check`. The instance-based CLI
report uses `core.instance.get_config` in place of `core.mod_pack.list`. To review and
sync icons, grant the operator `core.controller.update_config` and
`chat_relay.icons.manage`. The latter is disabled by default.
For server destinations, the operator also needs `chat_relay.server_emojis.manage`.
This permission is disabled by default. The bot needs Discord’s
[Create Expressions](https://docs.discord.com/developers/resources/emoji#create-guild-emoji)
permission on the destination server to add emojis.

## Optional Clusterio Graphics

### Enable enhanced images

1. **Start with a Clusterio export.** If the dashboard says **No exported images**,
   open a stopped instance using the desired mod pack and choose **Export data**
   in its actions menu. This requires `core.instance.export_data`. Alternatively,
   run `clusterioctl instance export-data <instance>`. The export host needs
   access to matching Factorio client artwork. Reuse a current export if you have one.
2. **For larger images**, install and enable the optional `graphics` plugin on the
   controller and the host that will build the catalog. The standard export works
   on its own. The optional plugin needs the exported defines and prototypes.
3. **Configure the build host.** Set `graphics.data_directory` on that host to
   the matching full Factorio client’s `data` directory. Make the matching mods
   available there. On the controller, set `graphics.host_id` to that host’s ID.
   The plugin builds catalogs for exported mod packs.
4. **Check the result.** Open **Chat Relay → Emojis** and choose **Refresh**.
   Look for **Graphics** next to the pack or in `icons doctor` output.
   An operator with `graphics.manage` can check `clusterioctl graphics status <pack-id>`.

Chat Relay automatically uses the catalog for each instance’s effective mod pack.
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

1. Choose a destination, then search or filter the icon list. Select individual
   icons or use the checkbox above the list to select all eligible matches.
2. Uncheck it to deselect only the current matches. Other selections stay
   intact. Use the **Selected** filter to see the whole selection and
   **Clear selection** to start over. Review up to 2,000 entries at a time.
3. Choose **Review selection**. Check the destination, pack, uploads,
   reused images and remaining slots. Identical images share one slot.
   Go back and remove blocked entries or reduce the batch if it exceeds capacity.
4. Choose **Confirm sync** for app emojis or **Add to** followed by the
   selected server’s name for server emojis. A review expires after five
   minutes. If the bot, pack, registry or inventory changes, review again.
5. Choose **Refresh** to verify the mappings. Synced items and locations
   appear automatically.

## Optional quality variants

Choose **Item quality** before selecting items. Pick a tier, then select just
the items you need. Each distinct combined image takes one slot at the selected
destination. Locations are unaffected. Review the combined images and confirm
the upload.

Chat uses verified variants automatically. Omitted and normal qualities always
use the base item. A tier is never printed separately. Standalone
badges from earlier builds remain on the application and are ignored.

## Recovery

Leaving the **Emojis** tab keeps the job running. Return to check progress or
choose **Stop after current icon**. After a stop or restart, review the same
selection again. Chat Relay reuses verified uploads.

| Symptom | What to do |
| --- | --- |
| An icon disappears from chat | Check the active pack and refresh the inventory. Review changed artwork or missing emojis again. |
| An upload result is uncertain | Check the exact app or server from the review before retrying. A pending upload with no matching name can be reviewed as `retry`. |
| A row shows `conflict` | Inspect the existing emoji and registry. A matching name alone cannot establish ownership. |

Keep `chat-relay-icons-<applicationId>.json` and each
`chat-relay-icons-<applicationId>-<serverId>.json` in the controller database
directory on persistent storage. Each file contains one destination’s mappings
and upload journal. Stop the controller before backing up or restoring these files.
After restoring, refresh against the same app and server.

The controller checks active packs on Discord connection, after export or
pack changes, and every four minutes while connected. These checks never
upload, adopt, rename or delete emojis.
