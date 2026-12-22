# Compatibility code

These paths keep older installs or saved data working. Each entry records when the code can go.
"Development builds" ran from `main` or a branch between releases. Search for `docs/compatibility.md`
to find the code.

| Code | Supports | Not needed since | Remove when |
| --- | --- | --- | --- |
| Autosave slot prediction in `instance.ts` and names without `.zip` in `autosaveLine` | Clusterio hosts without the `autosaveFinished` hook, including 2.1.2 | [Clusterio #1295](https://github.com/clusterio/clusterio/pull/1295), on master but not released | The `@clusterio/host` peer range starts at the first release with the hook |
| `legacyChatKind`, the optional `kind` in `ChatEvent` and the current time for unzoned stamps | Hosts on 1.0.x. They send a finished line and local time | 2.0.0 | A release requires hosts on 2.0.0 or later |
| Optional `prefix` in `ChatFromDiscordEvent` | Controllers through 2.1.0 | 2.2.0 | A release requires controllers on 2.2.0 or later |
| Defaults for absent fields in `validateGamePrefix` and `valuesOf` | A 2.2.0 or later CLI reading a controller through 2.1.0 | 2.2.0 | A release requires controllers on 2.2.0 or later |
| `researchIcons` in `TestNotificationRequest` | Dashboard tabs from development builds after 2.1.0. No release sends it | 2.2.0 | Any release. The schema accepts unknown fields, so those tabs keep working |
| Instance targets in `selectionSchema` | Dashboards from development builds after 2.1.0. Released dashboards send `packId` | 2.2.0 | The next major release. `index.ts` exports these messages |
| `off` as the default channel in `ChannelDirectory` and `valuesOf` | Configs with `off` in `chat_relay.default_channel_id` | Still accepted by the field | The field rejects `off` and `migration.ts` clears saved values |
| Two-clock prefix in `templateClocks` | Templates from the **Both** preset in 2.0.0 | 2.1.0 | `migration.ts` rewrites saved two-clock prefixes, or a major release drops them |
| `{servertime}` and the relative UTC clock in `normalizeTemplate` | Templates from development builds before 2.0.0 | 2.0.0 | `migration.ts` rewrites saved templates. Exports already hide the old text, so check the raw config |
| Booleans in `parsePingMode`, `migration.ts` and CLI edits | Configs and seeds from development builds after 2.1.0 | 2.2.0 | Every development install has started 2.2.0 or later, and its seeds are exported again |
| `retiredFields` in `lib/transfer.ts` | Version 1 seeds from development builds before 2.0.0 (debug switches) and 2.2.0 (artwork switches) | 2.0.0 and 2.2.0 | The seed version moves past 1 |
| Unnamed icons, quality badges and placeholder items in the emoji registry | Registries from development builds after 2.1.0 | 2.2.0 | A registry version 2 converts or drops them, and `icons names --restore` is gone. It writes unnamed records today |
| `planet` metadata in `lib/exportedIcons.ts` | Mod packs exported before Clusterio 2.0.0-alpha.24 | Clusterio 2.0.0-alpha.24 | Every pack in use is exported again |

Clusterio logs a warning when a host's plugin version differs from the controller's. Upgrade notes
already ask for the controller and hosts to be updated together.

Some code looks similar but still serves current versions. Keep it:

- `kind` is optional in channel lookups because Discord channels that cannot hold messages have none.
- Extended preview catches every failed achievement request, including one lost with the connection.
- Installed achievement artwork covers Clusterio 2.1.2, which does not export it, and packs without an export.
- The prefix editor accepts long labels because the Clusterio CLI can still save them.

When you add compatibility code, add a row and a comment that points here.
