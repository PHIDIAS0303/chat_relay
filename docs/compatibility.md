# Compatibility code

Use this checklist when [preparing a release](testing-and-releases.md#ship-a-version) or removing a fallback.
Search the source for `docs/compatibility.md` and check the **Remove when** column first.
A newer host can stop sending an old format while saved templates and exports still use it.
“Development builds” ran from `main` or a branch between releases.

| Code | Supports | Not needed since | Remove when |
| --- | --- | --- | --- |
| Autosave slot prediction in `instance.ts` and names without `.zip` in `autosaveLine` | Clusterio hosts without the `autosaveFinished` hook, including 2.1.2 | [Clusterio #1295](https://github.com/clusterio/clusterio/pull/1295), on master but not released | The `@clusterio/host` peer range starts at the first release with the hook |
| `legacyChatKind`, the optional `kind` in `ChatEvent` and the current time for unzoned stamps | Hosts on 1.0.x. They send a finished line and local time | 2.0.0 | The next major version, with 2.0.0 as the oldest supported host |
| Optional `prefix` in `ChatFromDiscordEvent` | Controllers through 2.1.0 | 2.2.0 | The next major version, with 2.2.0 as the oldest supported controller |
| Defaults for absent fields in `validateGamePrefix` and `valuesOf` | A 2.2.0 or later CLI reading a controller through 2.1.0 | 2.2.0 | The next major version, with 2.2.0 as the oldest supported controller |
| Instance targets in `selectionSchema` | Dashboards from development builds after 2.1.0. Released dashboards send `packId` | 2.2.0 | The next major version |
| `off` as the default channel in `ChannelDirectory` and `valuesOf` | Configs with `off` in `chat_relay.default_channel_id` | Still accepted by the field | The next major version. The setting's description still offers `off`, so rejecting it would break scripts |
| Two-clock prefix in `templateClocks` | Templates from the **Both** preset in 2.0.0 | 2.1.0 | `migration.ts` rewrites saved two-clock prefixes, or the next major version drops them |
| `{servertime}` and the relative UTC clock in `normalizeTemplate` | Templates and seeds from development builds before 2.0.0. Releases through 2.2.1 also accept them in new text | 2.0.0 | The next major version. A startup conversion alone would miss seeds and CLI edits |
| Booleans in `parsePingMode`, `migration.ts` and CLI edits | Configs and seeds from development builds after 2.1.0 | 2.2.0 | The next major version, with a note to start 2.2.0 or later first and export old seeds again |
| `retiredFields` in `lib/transfer.ts` | Version 1 seeds from development builds before 2.0.0 (debug switches) and 2.2.0 (artwork switches) | 2.0.0 and 2.2.0 | Version 1 seeds can no longer be imported |
| Unnamed icons, quality badges and placeholder items in the emoji registry | Registries from development builds after 2.1.0 | 2.2.0 | A registry version 2 converts or drops them, and `icons names --restore` is gone. It writes unnamed records today |
| The `icon` that `ChatEvent` accepts with an achievement and the controller ignores | Hosts through 2.2, which send their own artwork | The release that drops export artwork (#63) | The next major version. The schema accepts unknown fields, so only the comment and tests refer to it |
| Plain template strings and v1 seeds | Earlier controllers only stored full messages. The new controller keeps bodies and their layout choice together. | The Templates tab release | Retain while v1 seeds and legacy CLI writes are supported |
| Original test and plugin notice requests | Earlier dashboards only send one layer and read a closed provider schema | The Templates tab release | Remove after the last supported dashboard can use the newer requests |
| The request to reload in `verifyExpected` | Dashboard builds that omit a reviewed value. Reload open development tabs after the update to pick up `ControllerSettingsSaveRequest` and `InstanceSettingsSaveRequest`. Dashboards through 2.2.1 used Clusterio's config requests directly. | The release that checks settings at commit | The next major version can drop the message. A write without its reviewed value must still be refused |
| Optional `values` in `ChatEvent` and the shared template for a missing value in `MessageTemplate.forEvent` | Hosts through 2.2.1. They send only the sentence | The release that adds `{user}` and `{online}` to join templates | The next major version, with that release as the oldest supported host |
| Optional `values.reason`, `values.technologyName` and `values.technologyLevel` | Hosts through 2.3.1 omit these fields. Missing fields use the original sentence. An explicit null reason or level renders blank. | The release adding separate kick and research fields | Keep while hosts through 2.3.1 are supported. Saved `{technology}` remains valid independently of host version. |
| Optional `actor` in `ChatEvent` | Hosts through 2.2.1. They do not identify the player, so their joins and leaves stay separate | The release that adds player transfers | The next major version, with that release as the oldest supported host |
| Default for an absent `chat_relay.detect_transfers` in `valuesOf` | A newer CLI or dashboard reading a controller through 2.2.1 | The release that adds player transfers | The next major version, with that release as the oldest supported controller |
| Event guards in `module/events.lua` | Factorio before 2.0.22. Its API adds `on_cargo_pod_finished_ascending` in 2.0.22. The other guarded names are in every published 2.0 API | Factorio 2.0.22 | Chat Relay states 2.0.22 or later as the oldest supported Factorio |

Upgrade notes already ask for the controller and hosts to be updated together, but Clusterio only warns
about a mismatch. `index.ts` also exports the messages. Mixed versions therefore stay supported until
a major version sets a new minimum in its upgrade notes.

Saving controller settings from the dashboard needs a controller of the same release or a newer one, because
an older release refuses the save.

Some code looks similar but still serves current versions. Keep it:

- `kind` is optional in channel lookups because Discord channels that cannot hold messages have none.
- The prefix editor accepts long labels because the Clusterio CLI can still save them.
- `storedChoices` drops invalid plugin notifications because Clusterio loads an edited config file without
  validating it.
- `recoverTemplates` drops only the invalid plugin templates, for the same reason. The migration logs them at each
  start until Clusterio saves the repaired config.

When you add compatibility code, add a row and a comment that points here.

## The plugin interface

`lib/pluginApi.ts` is what other plugins rely on. They import it only through `dist/node/contract.js`, so other
files can move. `test/compat` has a frozen plugin for each form and the frozen types.
At the first release with `chatRelay`, those files must match what ships. After that:

- Add only optional settings. Never rename one, remove one or change its meaning.
- A breaking change needs a new name beside the old one. The old name stays until a major version.
- If a test in `test/compat.test.ts` fails, change the relay and not the test.
