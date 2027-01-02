# Sync Factorio icons to Discord

Open **Chat Relay → Emojis** with a [connected bot](discord-bot.md).
The pack at the top is the controller’s **default mod pack**.
If the tab or artwork is missing, [check setup and access](#recovery).

## Choose a destination

- **App** is the default. The bot can use these emojis across its servers.
  If there’s no dropdown, the app is already selected. If you see
  **Read only**, [check the slot count and your access](#recovery).
- **Server** adds emojis for members of one Discord server. If you have
  [server access](#permissions), use the dropdown beside the avatar to
  select a server. The app and each server have separate slot limits.

Choose your view **before** selecting icons. Switching between the grid and
the list or changing destinations clears pending selections. To review a
deletion before confirming, [start in the list](#remove-selected-emojis).

## Emoji grid

Try adding one icon. If the list opened instead, [start there](#sync-selected-icons).

1. Search for `iron-plate`. Hover over the tile or focus it to see its name
   and status. If it says **On Discord**, it’s ready to [use in chat](#chat-links).
2. Select an **Available** tile. It turns green and says **Adding**.
   Select it again to undo. Before uploading, check for **1 to add**
   and **0 to remove**.
3. If the counts match, choose **Apply**. The bottom bar shows the result,
   for example **Created 1 emoji**. The tile turns blue and says **On Discord**.

> **Apply permanently deletes every emoji marked Removing, with no second
> prompt.** This includes selections hidden by a search or another category.
> Selecting an installed tile marks it for removal. **Clear** discards all marks.

**Add all** and **Remove all** affect only matching tiles in the current
category. **Remove all** also cancels additions among those matches.
The bottom bar counts selections across all categories. Yellow in the slot
meter shows the pending change. One addition and one removal can cancel out
in the meter, so check both counts below the grid.

For a mix of additions and removals, stay on **Emojis**. Chat Relay starts
removals only after **all** uploads succeed. If there aren’t enough free
slots, apply the removals separately first.

## Sync selected icons

Choose **List and unlinked emojis** below the grid. When the pack has no
matching menu, the list opens automatically. Use **All** to search by name,
prototype ID or emoji name such as `:iron_plate:`. The type filter helps
find **Parameters**, **Fluids** or **Planets & locations**.

- **Add one.** Choose **Available to add**, find the icon and press **+**
  (**Add emoji**). The upload starts immediately.
- **Add several.** Check the rows you want. **Select all matching** includes
  rows beyond the ones on screen. Choose the **selected** count to review
  checked rows, including hidden ones. Check the slots needed, then choose
  the add button, for example **Add 3 app emojis**. This also starts immediately.
- **Check the result.** Choose **On Discord** to see the names Discord uses.
  The number here can differ from occupied slots because other packs and
  unlinked emojis can use slots too.

**Clear selection** unchecks all rows, including hidden ones.
When the list offers both **Add** and **Remove**, each button performs only
its own action. For scripts, see [adding emojis with clusterioctl](remote-administration.md#add-emojis).

<a name="remove-an-app-icon"></a>

## Remove selected emojis

Deleting an emoji affects **every object and mod pack that uses it on that
destination**. Older messages may lose the image. Adding it again creates
a new Discord ID. Other destinations and the mod pack artwork stay intact.

1. From the grid, open **List and unlinked emojis**. Choose **On Discord**.
   For one emoji, choose the trash button (**Remove from Discord**). For
   several, check the rows, review the **selected** count and choose the
   removal button, for example **Remove 2 server emojis**.
2. Check the app or server, emoji names, linked objects in this pack and
   the total affected across packs. Objects sharing one emoji free one slot.
3. Choose **Cancel** or press Escape to leave Discord unchanged. To proceed,
   choose **Remove emoji** or confirm the displayed number of emojis.

## Chat links

Share an item link such as `[item=iron-plate]` in Factorio chat. Chat Relay
looks for a verified server emoji for the game’s mod pack, then an app emoji.
If neither is available, Discord gets the readable name. Item and entity
quality variants use the base image. [See Discord examples](discord-visual-review.md#inline-icons).

A chest and its placed entity can share one emoji. Chat Relay automatically
links matching artwork in the same pack and destination. A matching name
alone never links an emoji. If `:iron_plate:` is taken, a new upload might
be named `:iron_plate_2:`. Changed artwork needs your approval.
Remnants and explosion effects are excluded. The **Explosion** virtual
signal is still available.

## Rename other emojis

In the list’s type filter, choose **Unlinked Discord emojis** to find editable
emojis outside Chat Relay’s registry. Choose **Rename**, enter 2–32 letters
(A–Z or a–z), digits or underscores and choose **Save name**. The ID, image
and slot stay the same. **Cancel** or Escape discards the edit.

## Remove another emoji

In **Unlinked Discord emojis**, choose **Remove from Discord** or check
several rows. Review the names and destination before confirming permanent
deletion. This selection is separate from the Factorio list. Animated and
subscription emojis don’t free standard server slots.

## Recovery

| What you see | What to do |
| --- | --- |
| No **Emojis** tab | Check controller read access and enable the [Asset Library plugin](#optional-clusterio-asset-library). |
| **No artwork available** | [Check the default pack](#set-up-the-asset-library), then choose **Refresh**. The tab stays visible while the library prepares artwork. |
| **Read only** or missing actions | If the slot count says **Unknown**, choose **Refresh** to retry the inventory check. If the count is available, check [permissions](#permissions) for the app or server. |
| A pending bot token change blocks edits | Return to **Settings**. Use **Apply** then **Confirm save** to save the draft, or **Revert** to discard it. |
| Too many linked entries | Select fewer icons. Each upload can include up to 2,000 entries, counting objects that share artwork separately. |
| **Changed** or **Missing** | Check the artwork and add it again if appropriate. Adding new artwork can leave the old emoji on Discord. [Review its removal](#remove-selected-emojis) first if you need the slot. |
| **Conflict** or an uncertain result | Check Discord and **Refresh** before retrying. Don’t assume an emoji with the same name is the right one. |
| An upload or removal stopped | Refresh the inventory and select only what remains. Completed changes stay in effect. |

Uploads already running on the controller continue when you leave the tab.
Return to **Emojis** for progress or choose **Stop after current icon**.
During a removal batch, **Stop after current emoji** or leaving the tab
prevents further requests. The current removal can still finish.

## Permissions

Grant these permissions to the operator’s **Clusterio role**.

| Action | Start with | Also grant |
| --- | --- | --- |
| View app inventory | Controller read access (`core.controller.get_config`) | `core.mod_pack.list` and `chat_relay.channel.check` |
| Add app emojis | View app inventory | `core.controller.update_config` and `chat_relay.icons.manage` |
| Manage server emojis | Add app emojis | `chat_relay.server_emojis.manage` |
| Remove linked app emojis | Add app emojis | `chat_relay.icons.remove` |
| Remove linked server emojis | Manage server emojis | `chat_relay.server_emojis.remove` |
| Rename unlinked emojis or migrate app names | Add emojis on that destination | `chat_relay.emojis.rename` |
| Remove unlinked emojis | Rename access for the destination | `chat_relay.emojis.remove` |

On **Discord**, the bot needs [Create Expressions](https://docs.discord.com/developers/resources/emoji#create-guild-emoji)
to add server emojis. It can edit its own with that permission. Editing or
deleting another user’s server emoji requires [Manage Expressions](https://docs.discord.com/developers/resources/emoji#modify-guild-emoji).

<!-- Older dashboards link to this name. -->
<a name="optional-clusterio-graphics"></a>

## Optional Clusterio Asset Library

Chat and notifications work without the library. Existing verified emojis
can still appear in chat. New Factorio emojis and notification images need
the library. Chat Relay installs an optional reader that connects to a
**separate controller plugin**.

### Set up the Asset Library

1. Install Chat Relay with optional dependencies enabled. For the matching
   controller plugin, check out the [Asset Library release](https://github.com/solarcloud7/clusterio-asset-library/releases)
   with the version under `optionalDependencies` in Chat Relay’s [package.json](../package.json).
   From that checkout run `pnpm install --frozen-lockfile` and
   `pnpm --filter @solarcloud7/clusterio-asset-library-plugin build`.
2. Add `packages/plugin` as `asset_library` to the plugin lists on the
   controller and the machine running `clusterioctl`. Restart the controller.
   Game hosts can stay headless.
3. Follow the [Asset Library setup guide](https://github.com/solarcloud7/clusterio-asset-library/blob/main/docs/clusterio.md#setup)
   to configure the Factorio client files and default pack. If you run a
   [separate service](https://github.com/solarcloud7/clusterio-asset-library/blob/main/docs/clusterio.md#use-a-library-that-runs-elsewhere),
   update it with the reader and plugin.
4. Check the pack under **Asset Library → Items**, then return to
   **Chat Relay → Emojis** and choose **Refresh**.

### Check the catalog

To inspect an instance’s effective pack and app inventory without changing
anything, replace `42` with the instance ID and run
[icons doctor](cli.md#icons-doctor).

```sh
clusterioctl chat-relay icons doctor --instance 42
```

This check uses `core.instance.get_config` in place of `core.mod_pack.list`
in the [view permissions](#permissions). Add `--json` for per-object
results, slot counts and suggested next steps. When the controller returns
a report, the process exits with the report’s `exitCode`.

| Exit | Meaning | Next step |
| --- | --- | --- |
| 0 | Healthy | New and unused entries alone need no action. |
| 1 | Needs attention | Check `steps` for artwork, link or upload problems. If slots are scarce, select fewer emojis. |
| 2 | Incomplete | Check the pack, Asset Library, registry and bot connection. |

If the command fails before returning a report, check the error first.
Without a catalog you can still
[manage unlinked emojis from the CLI](remote-administration.md#remove-or-rename-an-emoji).

The controller checks Discord for matching emojis when the bot connects,
when artwork changes and about every four minutes. These checks can link
matching objects without changing Discord. Setting `CHAT_RELAY_ICON_RECONCILE=false`
and restarting the controller disables automatic checks. Without fresh
verification, chat falls back to text after five minutes.

### Upgrade from Clusterio exports

[Back up the registry](#docker-storage-and-recovery) before upgrading. If you
used `graphics`, update Chat Relay first, then [move to asset_library](https://github.com/solarcloud7/clusterio-asset-library/blob/main/docs/clusterio.md#move-from-the-graphics-plugin).
Reapply the plugin settings and permissions.

Chat Relay 2.2 and earlier could use Clusterio exports. Existing emojis stay
on Discord. Only the default pack’s catalog appears here. If you delete an
emoji used by another pack, you’ll need its catalog to add it back.
Higher resolution artwork can appear as **Changed** until you approve it.
Compare [the two versions in Discord](images/discord-emoji-comparison.jpg)
or [inspect the detail](images/discord-emoji-detail.png).

## Rename existing app icons

Preview readable names for verified legacy app emojis. Substitute the bot’s
application ID and pack ID.

```sh
clusterioctl chat-relay icons names --application 234567890123456789 --pack 42
```

Repeat with `--apply` to rename in place. The IDs stay the same.
Use `--restore` to preview the original names and `--restore --apply` to
restore them before downgrading. If interrupted, preview again before retrying.

## Docker storage and recovery

Keep `controller.database_directory` on a persistent volume. Only one
controller should write the `chat-relay-icons-*.json` files. They store the
links for each bot and server. Settings exports omit them.

Stop the controller before backing up or restoring the database. Keep a copy
of the current volume before restoring a backup with its matching plugin
version. Start with the same bot and **Refresh** each destination. Restoring
local files cannot undo changes on Discord.
