# Inline item icons for Chat Relay

**Design proposal for [#26](https://github.com/PHIDIAS0303/chat_relay/issues/26)**

A Factorio item link reads naturally inside the player's sentence. Put one item icon before its name. Show explicit quality in parentheses with an optional badge. Keep names visible for accessibility. Preserve the player, instance and configured template.

| Available assets | Example after the author |
| --- | --- |
| Item icon only | Bring *[item icon]* Processing unit (Legendary) |
| No icons | Bring Processing unit (Legendary) |

The italic placeholders represent images. Never print them as text. Omitted quality stays omitted. Explicit Normal remains visible. Repeated links reuse the same emoji. A GPS ping in the same message can still have an Atlas attachment.

## Why the bot needs a setup step

[Discord application emojis](https://docs.discord.com/developers/resources/emoji#application-owned-emoji) belong to the application and can be used only by that app. The bot can manage them with its existing token. They do not require the Use External Emojis permission. Uploads persist and consume a shared application quota of 2,000, across all servers and clusters using that app. Do not request server emoji management permissions.

At design time FactoBot had zero application emojis. Dev One's active export contained 400 item entries and six quality entries. The current extractor produced 379 unique PNGs across both groups. That is a snapshot, not a proposed upload list. Recalculate before every operation. Store item and quality icons separately to avoid multiplying item count by tier count.

## Operator experience

See the [pilot selection](item-icons-pilot.png), [upload review](item-icons-review.png)
and [verified mappings](item-icons-synced.png) from a local Space Age installation.
The [narrow layout](item-icons-narrow.png) shows the same controls on a smaller screen.

1. Open **Chat Relay → Manage bot → Item icons**. Show the bot identity, active instance and effective mod pack, export freshness, and application quota. Keep the main page unchanged. Distinguish exported artwork from emojis installed in Discord.
2. Select **Text only** or **Inline icons** for display. Start with text for an unconfigured bot. Switching to inline uses already verified mappings. Saving settings, connecting a bot, replaying seeds, joining a server and chatting must never trigger an upload.
3. Choose a pack from an instance. Resolve its explicit pack or the controller default. Never silently substitute a different export. The pilot selects Iron plate and Processing unit. Filter to a category for separate bulk selection, or check individual rows across categories.
4. **Review upload** shows the exact bot, pack, selected entries, creates, reuse, conflicts, unavailable tiles and remaining slots. Explain that the upload persists on the application. Flag modded artwork for operator review before sharing. A preview makes no Discord changes.
5. **Upload N icons** applies that reviewed selection only. Show progress and separate results for created, reused, skipped and failed entries. Allow stopping before the next upload. Retry reconciles current state first. Never automatically delete unused emojis.
6. Verify by refreshing the inventory and rendering the sample using the actual mappings. Sending or editing a demo is a separate explicit action. The pilot should edit only the existing FactoBot demo after verifying its author, channel and unchanged content.

## Controller and CLI

### Current implementation

Use [icons doctor](cli.md#check-the-item-icon-registry) or **Manage bot → Item icons** for the
same read-only inventory check. Search by label or prototype, compare **Text only** with a
selection, then choose **Review selection**. **Select all items** selects new, changed and missing
items from the whole pack, even when search or filters hide some rows. It skips conflicts,
unavailable artwork, verified entries and quality tiers. Clear or uncheck items before
reviewing if you want a smaller batch. Reviews accept up to 2,000 entries at a time.
Shared images count once against the application quota. Check the upload and reuse counts
before proceeding. Only **Confirm sync** can create persistent emojis.
The dialog distinguishes proposed local artwork from the verified mappings used in live chat.
**Text only** previews the fallback. The catalog shows the Discord thumbnail beside a verified
mapping. **Planets & locations** ([#45](https://github.com/PHIDIAS0303/chat_relay/issues/45))
uses the pack’s `space-location` tiles. Named pings and explicit location links use verified mappings.
**Quality badges** ([#46](https://github.com/PHIDIAS0303/chat_relay/issues/46)) are shared across items.
After syncing those tiles, enable **Show quality badges** in Notifications and save the change.
Neither the setting nor the review creates emojis on its own.
Closing the dialog leaves a job running. Reopen it to check progress or stop after the current
upload. After cancellation or a restart, review the same selection again. Already confirmed
creates are reused. A response lost after Discord accepted an upload requires manual inspection.

The controller checks active packs when Discord authentication succeeds and every four minutes
while connected. It groups export and pack changes within two seconds into one check.
A pass reads one inventory across packs. Equal pixels share a digest even
after re-export. New and unused bindings require no automatic action. A renamed or missing
emoji cannot verify a binding. Refresh never uploads, adopts, renames or removes emojis.

| Request | Contract |
| --- | --- |
| `IconDoctorRequest(instanceId)` | Returns the active pack, export and check times, application, capacity, pending operations, prototype states and diagnostic guidance. Requires config read and channel check permissions. |
| `PlanIconSyncRequest(instanceId, selection)` | A selection contains only `{category, id}` references. Returns the application, pack, current free slots, planned create count, per-reference actions, review ID and expiry. Reads the inventory without writing to Discord. |
| `ApplyIconSyncRequest(reviewId)` | Starts the reviewed selection and returns its job status. Only one active job per operator is allowed. |
| `IconJobRequest(cancelId?)` | Reports the signed-in operator's latest job and durable upload count. A matching cancel ID requests a stop between uploads. Live job status resets when the controller restarts. |

Plan, apply and job access require `core.controller.update_config` and `chat_relay.icons.manage`. The latter is
not granted by default. Each operator has one pending review, valid for five minutes on one
authenticated bot connection. Applying consumes that review. Changing the pack assets, bot,
registry or inventory requires a new review. Only a definite rate limit permits bounded
automatic retry. A pending create with no matching remote name requires a new review marked
`retry`. An unverified name match shows `conflict` and gets no binding.

Back up `chat-relay-icons-<applicationId>.json` in Clusterio's controller database directory
with the controller stopped. Each file holds versioned bindings and the upload journal.
Only one controller should provision a given application. When restoring a file, verify it
against the same bot inventory. Missing ownership history cannot be reconstructed from
emoji names alone. No startup hook provisions icons.

### Planned operator tools

Build one controller service behind both `web/Bot.tsx` and `ctl.ts`. Reuse the existing export reader in `lib/exportedIcons.ts`, settings review UI, and Discord REST connection. Keep Discord credentials on the controller. Use typed control requests in `index.ts`. The client supplies instance IDs and prototype selections, never image bytes, file paths, URLs or credentials.

| Proposed CLI using `clusterioctl chat-relay icons` | Controller behavior |
| --- | --- |
| `status --instance <id>` | Return active pack, mapped entries, current quota and last verified inventory time. |
| `plan --instance <id> --item iron-plate --item processing-unit` | Read exports and inventory. Return a short-lived review ID and a machine-readable change list. |
| `apply <review-id>` | Recheck permissions and inputs. Enqueue exactly the approved changes. Return job ID. |
| `status --job <id>` | Show per-item results and recovery guidance. |
| `refresh` | Reconcile existing IDs against the bot inventory without uploading. |

- Require existing read access for status. For changes require controller edit access and a new opt-in `chat_relay.icons.manage` permission. Test notifications retain their separate permissions. Check authorization on the controller even when dashboard controls are hidden.
- Bind the plan to the operator, application ID, selected pack, export hashes, inventory snapshot and selection. Invalidate it on bot rotation, changed exports, external inventory edits or expiry. Recheck capacity immediately before writes. Serialize jobs per app. Designate a single provisioning controller when several clusters share a bot.
- Resolve each tile from the trusted export. Hash normalized pixel content and dimensions. Reuse identical artwork across items, quality tiers and packs. Derive stable Discord-safe names with a short hash. Keep the full digest locally. A name collision alone is insufficient proof of ownership.
- Persist a controller-side registry of application ID, digest, emoji ID and actual emoji name, plus pack and prototype bindings. Journal intended creates before the request and record each verified result immediately. Keep tokens, images and environment-specific Discord IDs out of portable settings and logs. Audit the operator, application, pack, job and counts.
- Encode compliant PNGs for Discord's [create application emoji endpoint](https://docs.discord.com/developers/resources/emoji#create-application-emoji). Honor [rate limits](https://docs.discord.com/developers/topics/rate-limits) and bounded retries. After a timeout or restart, reconcile remote inventory before retrying. If ownership cannot be established, flag the entry for review. Never overwrite a manual emoji.
- Treat export changes as a new plan. If a prototype's tile changed, use text until the new mapping is verified. Reuse unchanged mappings. Isolate different applications even when the bot token changes during a job. Reconcile on startup, manual refresh and a bounded periodic interval. Missing or stale inventory degrades to text.

## Upstream work and acceptance criteria

The registry and sync engine in [#26](https://github.com/PHIDIAS0303/chat_relay/issues/26) come first.
The controller owns one serial writer per application. A read-only comparison, explicit review
and approved apply are separate operations. No chat, startup or settings code can authorize a create.

1. [Doctor and health report #39](https://github.com/PHIDIAS0303/chat_relay/issues/39).
   Share one report between the CLI and dashboard. Show which layer has failed, the last
   successful check, and a recovery action. Report unknown separately from zero. A healthy
   installation exits 0, actionable drift exits 1 and an incomplete check exits 2. Include
   stable JSON fields for automation. Never upload, send a test or reveal tokens.
2. [Automatic change detection #40](https://github.com/PHIDIAS0303/chat_relay/issues/40).
   Compare on export changes, manual refresh and a bounded schedule. Group new, changed,
   unchanged, missing and unused entries by pack. Show a diff before approval. A changed
   export invalidates the old review. An unused image may still serve another pack.
3. [Icon browser #41](https://github.com/PHIDIAS0303/chat_relay/issues/41).
   Under **Manage bot**, compare exported thumbnails with verified Discord icons. Search by
   name or ID and filter by missing, synchronized, changed or unused. Show the current and
   proposed message, remaining capacity and each action. Check keyboard and narrow layouts.
4. [Docker and offline CI #42](https://github.com/PHIDIAS0303/chat_relay/issues/42).
   Persist the application registry and pending operations under the controller database
   directory. Test replacing the container with that volume intact. Startup reconciliation
   is optional and read-only. Run a fake Discord API and synthetic sprite sheets through
   plan, apply, interrupted write, restart and a no-op second run without Factorio downloads,
   live secrets or game artwork in the package.
5. [Shared prototype lookup #43](https://github.com/PHIDIAS0303/chat_relay/issues/43).
   Offer a versioned read-only lookup for [provider events #38](https://github.com/PHIDIAS0303/chat_relay/issues/38).
   For example, Surface Export could reference an item in a notification. Resolve the
   instance and pack from trusted context. Providers supply a category and prototype ID,
   without managing credentials, mappings, channels, URLs, files or uploads.

Keep the registry independent of category-specific display rules. Future sources can cover
fluids, entities, recipes, technologies and achievements.

## Message path

The controller resolves the live instance's pack and uses an in-memory lookup. There is no per-message Discord inventory request or upload. Format trusted [custom emoji tokens](https://docs.discord.com/developers/reference#message-formatting) only from verified names and IDs. Escape player and translated text separately. Retain blueprint redaction, suppressed mentions, inbound sanitization and routing checks. Keep tokens intact when splitting long messages. Prefer dropping optional icons before splitting a sentence that fits as text. Never retry an ambiguous send.

Share this formatting model with Extended preview. Mark unsynced local thumbnails as a proposed preview so operators can tell what Discord will actually receive. A disabled pack or an unavailable icon must never suppress the message.

## Delivery and acceptance

1. **Read-only inventory and text rendering.** Characterize the screenshot, adjacent links, explicit and missing qualities, unknown mods, disabled exports, markup, blueprints and mixed GPS messages. Verify zero Discord writes during discovery and preview.
2. **Provisioning pilot.** Implement the registry, plan and apply operations, CLI and fake Discord integration. Test denied permissions, stale plans, shared tiles, exhausted capacity, token rotation, rate limits, ambiguous creates, restart recovery and a second no-op run.
3. **Dashboard and end-to-end test.** Add the Manage bot dialog and desktop and narrow visual tests. Exercise the two-icon pilot against simulated Discord first. On approval, upload only those two to FactoBot, verify the IDs, edit the existing demo once and inspect the actual Discord client. Confirm a refresh and restart create zero duplicates. Review before any bulk rollout.

**Rollback** stops pending work before restoring the previous plugin build. Existing application emojis remain intact. Keep cleanup separate and explicitly reviewed because existing messages can reference old IDs.
