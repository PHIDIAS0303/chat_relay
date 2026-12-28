# Sync Factorio icons to Discord

Every item quality uses the same base icon. Both `[item=processing-unit]`
and `[item=processing-unit,quality=legendary]` show the icon and “Processing unit”.
Chat Relay checks the receiving server first, then the bot’s app. If neither
has a verified icon for the game’s mod pack, chat shows the name alone.
Earlier uploads with quality badges stay on Discord and Chat Relay ignores them.
See [examples in Discord Web](discord-visual-review.md#inline-icons).

## Choose a destination

Open **Chat Relay → Emojis**. Use the heading to choose a destination by
its bot avatar or server icon. The Clusterio breadcrumb shows the current
destination, for example **Chat Relay → Emojis → FactoBot**.

- **App** is the default. All games using that bot share its application emoji slots.
- **Server** adds emojis for everyone on the selected Discord server. These use
  the server’s static emoji slots. You can upload directly from the mod pack
  even if the app has no slots left.

Syncing never adopts an emoji by name, overwrites it or deletes it.
Choose one controller to manage uploads and check that you can share the
artwork, especially for modded packs.

## Emoji grid

When the selected pack has a menu layout, the picker groups icons in the game's
subgroup order. Search keeps matching icons in their original slots. Hover or
focus a category to see its name and match count. Parameters are under Signals.
Open **List and unlinked emojis** for other Discord emojis and entries without
a grid position. Without a layout the list opens directly.

Blue means installed and grey means available. Click an icon to mark it green
for upload or red for deletion. Click again to undo. **Add all** and **Remove all**
mark eligible search matches throughout the active category. **Remove all** also
cancels pending additions among those matches. The footer counts selections
across all categories and explains any capacity limit under **Apply**. **Clear** discards
the whole selection. **Apply** commits all marked changes across categories,
including hidden selections, with no additional confirmation.

The meter shows confirmed slot usage in blue. Yellow shows the pending change
and the projected total. Each Discord emoji counts once. **Clear** removes the
preview. If uploads alone would exceed the limit, apply removals separately
first. Changing destinations clears the draft and keeps the same pack’s
artwork visible while the new inventory loads.

After **Apply**, the toolbar shows progress and a stop button, then reports
what succeeded. Stopping lets the current operation finish and skips the rest.

Hover or focus an installed icon to inspect its links. Removing it permanently
deletes its Discord ID and unlinks it across packs. Re-adding creates a new ID.
Older messages can lose the image. For mixed selections, uploads run first.
If they fail or stop, removals do not start. Check the refreshed inventory after
an interruption. Completed operations stay in effect.

## Check the catalog

A mod pack supplies the artwork, even before you create a game instance.
**Artwork source** uses the controller’s default mod pack. An instance using
a different pack receives text without artwork. With `core.mod_pack.subscribe`,
the pack name links to its Clusterio page. Changing the default or destination clears
the selection.
Identical images share a slot within each destination.

Use **On Discord** to see the emojis you can inspect for this pack and the
destination’s editable unlinked emojis. This count can differ from occupied
slots. Other packs, unavailable entries and permissions can affect visibility.
**Available to add** shows eligible images. **All** also includes entries that
need attention. Combine the type filter with a search by name, prototype ID or
Discord shortcode. These filters follow you across destinations. Choose the
mod pack name to open its Clusterio page.

Choose **Parameters** for the ten numbered blueprint parameters (0–9) and
the item, fuel, fluid and signal parameter icons. They also appear in **All types**.
**Virtual signals** keeps ordinary signals such as Explosion. Shared artwork
still takes one slot, and removal lists the underlying objects.

The list hides unused planets and locations that have left the current catalog.
Their saved links and Discord slots remain intact. They still count toward the
impact of removing an emoji they share with another object.

Check the destination, default mod pack, Asset Library source and free slots. For a read-only report
on one instance’s effective pack and the app inventory, run [icons doctor](cli.md#icons-doctor).

Viewing the dashboard inventory requires `core.controller.get_config`,
`core.mod_pack.list` and `chat_relay.channel.check`. The instance-based CLI
report uses `core.instance.get_config` in place of `core.mod_pack.list`. To sync
icons, grant the operator `core.controller.update_config` and
`chat_relay.icons.manage`. The latter is disabled by default.
For server destinations, the operator also needs `chat_relay.server_emojis.manage`.
This permission is disabled by default. The bot needs Discord’s
[Create Expressions](https://docs.discord.com/developers/resources/emoji#create-guild-emoji)
permission on the destination server to add emojis.

<!-- Released dashboards link to this name. -->
<a name="optional-clusterio-graphics"></a>

## Optional Clusterio Asset Library

When the Asset Library plugin is missing or disabled, the **Emojis** tab is hidden.
Chat, notifications, pings, test messages and settings keep working, and emojis
already added keep appearing in chat. You can still [manage unlinked Discord emojis
from the CLI](cli.md#icons-external). The tab stays visible while an enabled library
is preparing a catalog or its service is offline.

Icon previews, new icons and event images need the Asset Library reader and plugin.
They use artwork from the controller’s default mod pack.
A Clusterio export alone no longer supplies images.

Package managers install the optional `@solarcloud7/clusterio-asset-library` package
with Chat Relay. If your Docker image omits optional dependencies, rebuild
it with optional dependencies enabled and restart the controller.

For **Research Complete**, update the reader, controller plugin and service together.
The card shows the native technology image below the title. A productivity badge can
extend past the usual 256 px square. When the native image is unavailable or exceeds
512 KiB or 2,048 pixels per side, Chat Relay tries the verified smaller catalog image.
Emoji approvals and achievement thumbnails keep using the catalog.

### Set up the Asset Library

The images come from a full Factorio client. The Asset Library plugin prepares them in a service
of its own beside the controller, so your game servers can stay headless.

1. **Get the release.** The plugin is not published on npm. Check out
   [v0.10.1](https://github.com/solarcloud7/clusterio-asset-library/releases/tag/v0.10.1), then run
   `pnpm install --frozen-lockfile` and
   `pnpm --filter @solarcloud7/clusterio-asset-library-plugin build` in it.
2. **Install the plugin** on the controller and the machine running `clusterioctl`. Add its
   `packages/plugin` folder to each plugin list as `asset_library`. Hosts do not need it.
   Restart the controller.
3. **Choose the artwork.** Open **Asset Library** on the dashboard and follow the
   [plugin guide](https://github.com/solarcloud7/clusterio-asset-library/blob/v0.10.1/docs/clusterio.md#setup).
   It covers the Factorio account, the folder for Factorio versions and the default mod pack.
4. **Check the result.** An operator with `asset_library.manage` can run
   `clusterioctl asset-library status <pack-id>` and look for `available: true`. In
   **Chat Relay → Emojis**, choose **Refresh** and check the pack and its inventory.

To keep a service that you run separately, update it to v0.10.1 too and
[connect the plugin to it](https://github.com/solarcloud7/clusterio-asset-library/blob/v0.10.1/docs/clusterio.md#use-a-library-that-runs-elsewhere).

If you used the `graphics` plugin, update Chat Relay first. This version finds the plugin under both
names, but Chat Relay 2.2 and earlier only look for `graphics`. Then
[move to `asset_library`](https://github.com/solarcloud7/clusterio-asset-library/blob/v0.10.1/docs/clusterio.md#move-from-the-graphics-plugin).
Its settings and permissions do not carry over.

If the service stops, chat and notifications continue without new images. An announcement waits up
to five seconds for its artwork. Images return when the service does. In **Emojis**, choose
**Refresh** before you approve icons after an outage.

Chat Relay asks the Asset Library for item, entity, virtual signal, fluid, location,
achievement and technology art by name. It uses existing Clusterio locale text for
labels when available. Opening the dashboard, reading chat and browsing emojis never
start Factorio. If the default mod pack changes or its artwork is withdrawn, the relay discards stale previews and
approvals for pending uploads. Messages remain readable as text.

### Upgrade from Clusterio exports

Chat Relay 2.2 and earlier could read icons from a Clusterio export and from the pack
of each instance. The registry and Discord emojis stay in place after upgrading.

- **Without a catalog**, chat keeps using each registered emoji for the mod pack it was
  added for, while the emoji still exists on Discord. There is no current artwork to
  compare, so Chat Relay relies on your earlier approval. The same applies to
  instances using another mod pack.
- **With a catalog**, Chat Relay compares the artwork. Catalog images often have a higher
  resolution than an export, so those entries can show **Changed** and appear as text
  until you sync them. Each new image needs an emoji slot. Syncing leaves the old emoji
  on Discord, so choose **Remove** on a **Changed** entry before adding it again if you
  want to reuse its slot. The confirmation names other entries that still use that emoji
  and counts the mod packs that lose it. You can't add it back for a pack without a catalog.

The Emojis tab lists registered emojis for the default mod pack once it has a catalog.
Without one, or for emojis added only for another pack, delete them in Discord if you
need their slots.

The dashboard keeps category icons at their supplied resolution and requests
64 px previews of visible entries. Discord uploads use
the original tile up to 128 px.
For example, a 128 px planet can use its full detail and a 56 px item scales
to fit. Original game files stay on the service.

In this historical Discord Web comparison, both sets of emojis take up the same space in
chat. The standard export used 32 px source images. The Asset Library supplied 128 px
art for the two planets and 64 px art for the three items. Open the
[full-size comparison](images/discord-emoji-detail.png) to see the difference
in the coastlines on Nauvis and the lava on Vulcanus.

![Discord Web showing the same five emojis before and after enabling the Asset Library, with both sets enlarged below](images/discord-emoji-comparison.jpg)

Updating a catalog can change the artwork and the number of slots needed.
New artwork refreshes the inventory without uploading anything.
Sync changed icons to use the new artwork. Identical images can reuse a
verified emoji even if the sheets were repacked.

## Chat links

In player chat, `[entity=small-biter]`, `[virtual-signal=signal-A]` and
`[fluid=crude-oil]` use the same lookup as item and planet links. Chat Relay
looks up the exact category and prototype in the game’s mod pack. It uses a
verified emoji on the destination server first, then the bot’s app emoji.
Without either, it sends the readable name. Item and entity quality tags use
the base artwork. Sharing a name alone never links different images.

## Sync selected icons

Choose the **+** button beside an icon to add just that icon immediately.
When Discord confirms the emoji, the row shows its actual name between
colons, for example `:iron_plate:`. Search by that name or filter by **On Discord**.

New app and server emojis use the Factorio prototype ID. For example,
`iron-ore` becomes `:iron_ore:`. Chat Relay uses lowercase letters, numbers
and underscores, shortens long IDs to 32 characters and adds a suffix such
as `_2` if the name is taken.

Add an image once. For example, a chest item and its placed entity can share
one Discord emoji. Chat Relay links eligible objects with identical artwork
in the same mod pack and destination. Background checks fill in missing links
for existing emojis and new matching objects without using another slot.
They first verify the emoji on Discord and an existing match in the pack.
An object whose artwork changed still needs your approval to update.

Remnants and explosion effects stay out of the picker and automatic linking.
The grid uses the Asset Library's menu positions for the remaining objects.
For example, Water appears in **Fluids** even though it shares artwork with
a splash. Only an image with no remaining position can use a slot from an
excluded effect. Ordinary virtual signals such as Explosion remain available.
Existing links still count toward the impact of removing a shared emoji.

The built-in list excludes the prototype IDs `simple-entity-with-force`
and `simple-entity-with-owner` across all categories from the catalog and new additions. Existing
bindings still work and count toward the impact shown before removal.

For a batch, click rows or use the checkbox beside **Factorio object** to select
all eligible matches, including rows beyond the visible list. If you can add emojis
but cannot remove them, the checkbox skips installed emojis with no update available.
The bottom bar shows the
selection count and the slot impact of each available action. Unchecking
a row only changes the selection. It leaves the emoji on Discord and in chat.
Deselecting matches preserves selections outside the filter. Choose the **selected** count to see
the full selection and **Clear selection** lets you start over.

The button counts the images to add. The limit is 2,000 entries including
aliases per request. The slot estimate counts only new images and the
controller checks capacity again before upload.
Depending on the destination, **Add 3 app emojis** or **Add 3 server emojis**
immediately starts adding those three images. The **Settings** tab has
separate Save and Discard controls.

The controller checks the bot, pack, registry and Discord inventory before
applying the selection. If they change, choose **Refresh** and check the list
before syncing again. If the selection exceeds capacity, choose fewer icons.

## Remove an app icon

Choose the bot’s **App** destination and filter by **On Discord**. Choose the trash button beside the emoji name. Check the bot, emoji name and number of affected entries and mod packs, then choose **Remove emoji**. Cancel or press Escape to leave it unchanged.

This permanently deletes one Discord app emoji and frees one slot. All entries sharing that emoji lose their app binding, even in other packs. Server emojis and source artwork stay intact. Older messages may lose the image. To use the artwork again, choose **Add emoji** for the entries you want. The replacement has a new Discord ID.

Removal requires the usual icon management and pack access plus `chat_relay.icons.remove`, disabled by default. The separate permission for **Unlinked Discord emojis** does not grant this access. **Changed** and **Unused** entries can be removed too. Chat Relay checks the bindings and Discord inventory again before deleting. If confirmation fails, check the refreshed inventory before acting. An interrupted removal can leave an entry marked **Missing**. You can add it again.

## Remove selected emojis

Choose the app or server, filter by **On Discord** and check the entries you want
to remove. **Select all matching** affects only matching rows. Selections from
other searches remain checked. Use **Selected** to check the whole selection.
With a mixed selection, **Add** applies only to missing additions and **Remove**
applies only to eligible emojis already on Discord.

Choose **Remove 2 app emojis** or **Remove 2 server emojis**, for example.
Check the destination, names, slots and affected mod packs before confirming.
Each emoji lists the linked objects in this pack, including matches outside
your current filters. The total also counts entries in other packs.
Entries sharing an emoji count as one removal. Deleting it affects every entry
using it on that destination, including entries outside the filter or pack.
Older messages may lose the image. Cancel or press Escape to leave Discord unchanged.

Registered server removals require `chat_relay.server_emojis.manage` and
`chat_relay.server_emojis.remove` in addition to the usual icon management
and pack access. Server removal is disabled by default. The bot must also be
allowed to delete each emoji on that Discord server.

Chat Relay rechecks each emoji before removing it. **Stop after current emoji**
leaves the rest alone. Leaving the tab or losing access also stops further requests.
Completed removals are permanent. If a reply is lost, the batch stops without
retrying. Refresh the inventory before selecting any remaining emojis.

## Rename existing app icons

Back up the controller registry as described in [Recovery](#recovery).
With the same permissions as [Rename other emojis](#rename-other-emojis),
preview the changes for the intended bot application and mod pack.

```sh
clusterioctl chat-relay icons names --application <application-id> --pack <mod-pack-id>
```

Add `--apply` to rename verified legacy app emojis in place. The command
checks the current catalog, binding, Discord ID and recorded name. It skips
server emojis, other emojis, old quality variants and unused artwork.
The IDs and images stay the same. If interrupted, preview again to check
the remaining changes before resuming.

Use `--restore` to preview reverting migrated names and `--restore --apply`
to revert them. This applies to all migrated icons still verified for that pack.
Revert before downgrading. Older versions may reject registries containing
readable app names. Keep a matching backup of the plugin and registry.

## Rename other emojis

**Unlinked Discord emojis** lists editable emojis outside Chat Relay’s registry.
An emoji such as `:gleba:` also appears under **Planets & locations** when its
name matches the pack’s prototype ID. A name match is only a search hint.
The artwork can differ. Chat Relay never adopts these emojis or sends them
in chat based on their name. **Add emoji** can create a separate emoji with a
numeric suffix if that name is taken.
Unlinked emoji selection and removal controls are separate from Factorio icons.

Choose **Unlinked Discord emojis** in the filter beside the search box. Search by name, choose
**Rename**, edit the name and choose **Save name**. Use 2–32 letters
(A–Z, a–z), digits or underscores. **Cancel** or Escape discards the edit.
A catalog is optional for this action.

Grant `chat_relay.emojis.rename` in addition to the sync permissions for
that destination. It is disabled by default. Discord permits the bot to
[rename its app emojis](https://docs.discord.com/developers/resources/emoji#modify-application-emoji).
On a server, the bot needs
[Manage Expressions](https://docs.discord.com/developers/resources/emoji#modify-guild-emoji)
to rename someone else’s emoji. Create Expressions also allows the bot to
rename its own eligible server emojis.

The list excludes known Chat Relay uploads, names matching its generated
patterns and managed or unavailable emojis. Only the name changes. The
image, roles and occupied slot stay the same. If the result is uncertain,
refresh before trying again.

## Remove another emoji

In **Unlinked Discord emojis**, choose **Remove** beside an eligible emoji. Check the
name and destination, then choose **Remove emoji** to delete it from Discord.
This is permanent and older messages may lose the image. **Cancel** or Escape
leaves it unchanged. If the result is uncertain, refresh before trying again.

You can also check multiple rows in **Unlinked Discord emojis** and confirm the selected
names together. These selections are separate from catalog icons. Animated
and subscription-only server emojis do not free standard server slots.

Removal requires the rename permissions above and `chat_relay.emojis.remove`,
which is off by default. The bot also needs permission to
[delete the server emoji](https://docs.discord.com/developers/resources/emoji#delete-guild-emoji)
when the destination is a server. The action never targets registered Chat Relay icons.

## Recovery

Before upgrading, back up the controller’s `chat-relay-icons-*.json` files. After
adding an entity, fluid or virtual signal, older builds cannot read that
registry. To downgrade, stop the controller and preserve the latest registry
before restoring the matching earlier files and plugin. A backup cannot
reverse Discord changes. Reconcile any later additions and deletions before
uploading again.

Leaving the **Emojis** tab keeps the job running. Return to check progress or
choose **Stop after current icon**. After a stop or restart, sync the same
selection again. Chat Relay reuses verified uploads.

| Symptom | What to do |
| --- | --- |
| An icon disappears from chat | Check the active pack and refresh the inventory. Sync changed artwork or missing emojis again. |
| An upload result is uncertain | Inspect the selected app or server in Discord and refresh the inventory before retrying. |
| A row shows **Conflict** | Inspect the existing emoji and registry. A matching name alone cannot establish ownership. |

## Docker storage and recovery

The controller stores `chat-relay-icons-<applicationId>.json` for each bot and
`chat-relay-icons-<applicationId>-<serverId>.json` for each server in
`controller.database_directory`. Each private journal holds upload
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
   Stop a separate Asset Library service before copying its storage, or import the client and mods again later.
2. For a restore, keep a copy of the current volume first. With the
   controller stopped, restore the backup to the original mount. Keep
   application IDs, server IDs and filenames unchanged. Remote uploads survive a restore.
3. Start the replacement with the same bot and run **Emojis → Refresh**
   for each destination or use `icons doctor`. Check the pack and pending rows before approving any
   new uploads. A different application starts with separate mappings.

The controller checks icon bindings on Discord connection, after catalog or
pack changes, and every four minutes while connected. These checks can save
new links locally. They never upload, adopt, rename or delete emojis.
Dashboard inventory views and `icons doctor` are read-only.
To turn off automatic reconciliation,
set `CHAT_RELAY_ICON_RECONCILE=false` on the controller and restart it.
This setting covers both app and server checks. Manual checks and approved
uploads still work. With automatic checks disabled, icons fall back to text
when the five-minute verification cache expires.
