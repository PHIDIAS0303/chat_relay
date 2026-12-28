# Local Chat Relay operations

These commands target an existing Surface Export development stack on Docker Desktop.
They expect a controller at localhost port 8080, containers named `surface-export-controller`,
`surface-export-host-1` and `surface-export-host-2`, and one running game per host.
They use the controller's existing control config inside the container. No token goes in this checkout.

Use Node 24, the pinned pnpm, Windows Chromium baselines and Linux containers. Run
`pnpm install --frozen-lockfile` and `pnpm exec playwright install chromium --only-shell` first.
Set `SURFACE_EXPORT_ROOT` to the absolute Surface Export checkout path if it differs from
`../../FactorioSurfaceExport`. Run commands from the Chat Relay root.

| Command | Effect |
| --- | --- |
| `pnpm run doctor` | Check mount paths, container health, the loaded plugin, served assets, host assignments and player counts. Requires empty games. |
| `pnpm run verify` | Run lint, tests, package smoke and the Windows browser suite without touching the local cluster. |
| `pnpm run test:concurrency` | Run the [two-tab tests](testing-and-releases.md#two-tab-settings-tests) on a disposable controller. |
| `pnpm run test:concurrency:live` | Require an explicit mode for the [localhost prefix check](#two-tab-check-on-localhost). |
| `pnpm run test:game` | Run the [optional isolated two-host test](testing-and-releases.md#full-game-tests). |
| `pnpm run test:discord` | Require an explicit [live Discord mode](#live-discord-check). Never run by CI or `verify`. |
| `pnpm run deploy:local` | Run preflight and verification, stage the packed plugin and replace the running copy. **Interrupts both games.** |
| `pnpm run deploy:verify` | Check the running installation, allowing online players. |
| `pnpm run deploy:rollback run-XXXXXX` | Restore a saved copy by operation ID, retaining the displaced copy under a new ID. **Interrupts both games.** |

Use a reviewed checkout, check for unrelated changes and schedule a quiet window. Anyone can join
between the final player query and shutdown. Normal live notifications may fire during restarts.
These commands never change channel assignments or publish packages.

## Two-tab check on localhost

Use this only with permission to change the in-game prefix on the Surface Export development
stack at localhost port 8080. The default tests never select this stack. Keep both games empty
and avoid other edits until the check finishes. The controller must have autosave enabled and
the standard `[discord]` prefix both in memory and on disk.
If you use a custom prefix, leave it alone and run the disposable tests instead.

```powershell
pnpm run test:concurrency:live --live
```

After verifying the installation and player counts, a temporary browser opens two pages
using the controller's existing control account. The pages compete to save two short, unique
prefixes. A separate connection verifies the stored values and restores the default only
if the current prefix still belongs to this run. After restoring, the check waits for the
controller to replace its configuration file and verifies the original prefix in that file
and in memory. Allow a full autosave cycle. The check polls 30 times at 2.5-second intervals,
so a longer autosave interval may require recovery. Instance route changes stay on the disposable
controller. The live check sends no test messages. The running dashboard may perform normal
Discord lookups. Do not enable browser debugging or tracing during a live check.

If interrupted or disk verification times out, confirm no check is running, check that the
controller is saving, inspect the current prefix, then run
`pnpm run test:concurrency:live --recover`. This only checks or restores the prefix. It never
repeats the competing edits. It uses the pending record in `~/.chat-relay/live/settings.json`.
If the build or prefix differs, stop and reconcile with the other administrator before doing
anything else. A successful check archives the record in the same private directory.

## Live Discord check

Use the local development controller and **Chat Relay E2E → #visual-review** only. In Discord
Web, copy that channel's link. Pick a running test instance whose saved Research Complete
route goes to that channel alone. Use the default mod pack. To verify the research card
alone, run the read-only check first. The second command posts one marked sample and
leaves it for visual review. Neither changes any commands, emojis or routes.

```powershell
pnpm run test:discord --check-research $channelLink $instanceId $packId
pnpm run test:discord --live-research $channelLink $instanceId $packId
```

Both modes require the native Mining productivity image. The bot needs View Channel,
Send Messages, Embed Links, Attach Files and Read Message History. The probe rechecks
the permissions, saved route and pack before sending. If a post is interrupted, use recovery below.

For the full check, choose an item with one unique image that is available to add.
Check `chat-relay icons packs` and `chat-relay icons list` in the
[CLI reference](cli.md) for the pack ID and selectors. Pass just the item name, e.g. `battery`.

```powershell
pnpm run test:discord --check $channelLink $instanceId $packId battery
pnpm run test:discord --live $channelLink $instanceId $packId battery
```

**Check** verifies the running installation, destination, command preview, free slot, selected
item, saved route and artwork. It reads Discord without sending anything. The bot must be able
to read message history, post embeds and attachments, and create and remove its own server
emojis. The controller supplies its existing credentials. Keep them out of command lines.

**Live** repeats those checks. Use it only with permission to make the following changes.
Avoid concurrent edits, including upload previews under the same control account.

1. Register one randomly named, disabled slash command with no access grants. Check its saved definition and
   Discord registration, then remove it. The test never invokes the command.
2. Upload one new server emoji. Check its uploader, Discord ID, job and single pack link,
   then remove it. The check stops if existing server emojis are missing or renamed,
   even in another pack. It compares the whole server registry and Discord inventory
   with the originals after cleanup.
3. Send one marked Research Complete sample using the dashboard's test request. Leave it
   in the channel. The bot checks the author, marker, main embed image and its actual
   dimensions, then downloads the PNG and compares its SHA-256 with the pack artwork.

### Compare a Discord Web screenshot

The bot reads the posted message and attachment through the Discord API. To check
how Discord renders the card, take a separate screenshot. Open the printed message link in the existing
[Discord Web session](discord-visual-review.md#compare-a-change-in-discord-web).
Check the run marker, **Research Complete** title and complete sample text. Wait for `research.png`
to load. A blurry 32-pixel placeholder can appear first. Crop to this message alone, including
the whole card, and save the PNG or JPEG without resizing. Use the JSON receipt path printed
by the run.

```powershell
pnpm run test:discord --visual $receiptPath $screenshotPath
```

**Visual** works offline. It checks the PNG stored in the receipt, then looks for the
same artwork in the crop at standard display scales, allowing for compression. Older
receipts still check the original thumbnail. The comparison uses a
fresh offline Chromium session to decode the files. It never opens your signed-in browser.
At other display scales, inspect the result at 100% zoom. Check text and layout in the client
even if the image matches. An older message can share the same art.

### Recover an interrupted Discord check

```powershell
pnpm run test:discord --recover $channelLink
```

The harness keeps one pending record per server under `~/.chat-relay/live/`. A new live run
refuses to overwrite it. Check for an active operator and inspect the channel first.
Recovery checks the recorded identity and impact again before cleaning up a test entry.
The check verifies the regular channel too when research goes to maintenance. If it stops
before submitting the post, recovery checks the inventories without looking for a message.
It never creates a new entry or posts another message. If the post was in progress, it
looks for the exact marker among the last 50 messages. Completed receipts include the
message link and verified PNG when available. Keep these files and the screenshot private.

If the ID, version, job, pack or links no longer match, stop and reconcile the record with
the controller and Discord. Never guess ownership from an emoji or command name. Keep the
record until the original inventory is accounted for.

## How deployment works

Doctor and verification check the path in each service's Clusterio plugin list. Hosts must use
the shared external plugins folder. The controller can use that folder or an image containing
`/clusterio/plugins/chat_relay`. Both checks compare the runtime files on all three services
with the host package and compare the served browser assets byte for byte. An unexpected
mount, missing registration or different build fails verification even at the same version.

Staging, deployment and rollback here require the shared folder on all three services. On an
image-based controller these commands stop before staging or shutting anything down. Restarting
the container reloads the same plugin. To roll back that setup, recreate the controller from
its previous image and restore the matching host folder together, preserving the data volumes.
Run `pnpm run deploy:verify` after both hosts reconnect.

The staging helper extracts the tarball under `ci-artifacts/chat-relay/run-XXXXXX` in the
Surface Export checkout and tries dependency installation in the host image. To rehearse this
step without stopping services, run `pnpm run test:package` then `node scripts/local.mjs stage`.
A rehearsal leaves the candidate for inspection and creates no rollback copy.

The command checks the live installation again, writes `plan.json`, stops hosts before the
controller, and moves only `docker/seed-data/external_plugins/chat_relay` to `previous`.
It starts the controller first, then each host. It verifies the mounted build against the web
server and checks that each original instance is running on its original host and answers RCON.
A live Discord message still requires a separate authorized test.

## Recovery

If starting or verifying the replacement fails, the command attempts to restore and verify
the original. Each successful deployment prints its rollback ID. Rolling back moves that
operation's `previous` directory back into service. Use the new ID to undo the rollback.

If interrupted, inspect Docker state, the latest operation plan and both directories before
retrying. Stop any remaining hosts then the controller before moving files. If the live folder
is missing, restore the operation's `previous` folder to the recorded live path. Preserve any
failed candidate separately. Start the controller and each host in turn, waiting for health.
Run `pnpm run deploy:verify`. Only clear an abandoned empty `ci-artifacts/chat-relay/lock`
directory after confirming no deployment is active. Keep rollback copies until the replacement
has been accepted.
