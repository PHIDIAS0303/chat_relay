# CI and releases

## Checks

Pull requests, pushes to main, rehearsals and release tags run Lua lint, the Clusterio workspace
build and tests, standalone Linux package checks and Windows dashboard tests. The Linux job
extracts the save module from the tested tarball and runs it under Lua 5.2. Syntax errors,
runtime errors and failed assertions stop publication.

To block merges as well, require pull requests and passing status checks in a GitHub ruleset
for `main`. Select the Lua lint, workspace test, package, visual and changelog checks from a
completed PR run. The release workflow alone cannot enforce branch protection.

Use Node 24, the pnpm version in `package.json`, Lua 5.2 and Docker Compose with Linux containers.

```sh
pnpm install --frozen-lockfile
pnpm run lint
lua5.2 test/player-events.lua
pnpm run test:package
pnpm test --coverage
```

`test:package` builds via `prepack` and installs `dist/chat_relay.tgz` in a clean container.
The consumer pins Clusterio to the development versions and resolves the plugin's production dependencies
as a new installation would. BuildKit caches the pnpm store on the same builder. The loader runs offline
as an unprivileged user with a read-only filesystem. It checks the plugin declaration, controller, instance,
CLI, save module, dashboard route and manifest bundle. It does not start game servers or connect to Discord.

Unit coverage covers the root TypeScript files, `lib/` and `discord/`. Download the `unit-coverage`
artifact and open `index.html` for details. The dashboard has [separate browser tests](../README.md#dashboard-regression-tests).

### Full game tests

The [planned two-host suite](https://github.com/PHIDIAS0303/chat_relay/issues/7) belongs on a separate
manual or scheduled run. On a persistent Docker builder, populate a private volume per Factorio version
and platform once, before either host starts. Give the hosts separate writable game data, discard saves
and credentials between runs and skip the graphical client. Keep the headless installation out of release
artifacts. A fresh hosted runner cannot reuse a previous runner's local Docker volumes.

## Rehearse a release

Run **CI → Run workflow** in Actions. This runs all checks, validates the version and notes and uploads
the tarball and `release-notes.md` together for 14 days. A manual run never publishes, even on a tag.
For a local rehearsal after `pnpm run test:package`, run `node ci/release.mjs` and inspect
`dist/release-notes.md`. Use `npm publish ./dist/chat_relay.tgz --ignore-scripts --tag rehearsal --dry-run`
to preview the package without publishing it.

## Enable releases upstream

1. Confirm maintainer access to `@phidias0303/chat_relay` on npm. Reserve a new version for the release.
2. The publish job targets the `npm-publish` GitHub environment. We recommend that the repository owner
   configure required reviewers and restrict release tags to maintainers.
3. In [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/), authorize GitHub Actions for
   `PHIDIAS0303/chat_relay`, workflow `ci.yml`, environment `npm-publish`, with direct publishing enabled.
   No stored npm token is needed.
4. After a successful rehearsal, set the upstream Actions repository variable `CHAT_RELAY_PUBLISH` to the
   exact tag, for example `2.1.0`. Leave it unset for checks only. Setting it to `true` enables all
   supported new release tags. The workflow uses pnpm to build and pack and the npm CLI for OIDC publication.

## Ship a version

Merge the version bump and a matching, nonempty `## v2.0.0` section in `CHANGELOG.md` into main,
substituting the release version. Create and push **one** matching tag on that commit. Both
`v2.0.0` and the historical `2.0.0` spelling work. Only a newly created upstream tag can publish.

| Example tag | npm channel | GitHub release |
| --- | --- | --- |
| `v2.0.0` | `latest` | Stable |
| `v2.1.0-alpha.1` | `alpha` | Prerelease |
| `v2.1.0-beta.1` | `beta` | Prerelease |
| `v2.1.0-rc.1` | `rc` | Prerelease |

For example, install a candidate with `pnpm add @phidias0303/chat_relay@rc`.
To promote it, release a new stable version without the suffix. Review the version and channel before
approving the environment. A stable release moves `latest`.

After all four CI jobs pass, the publish job sends the tested tarball to npm with provenance.
The GitHub release job downloads the same artifact by ID and attaches it with the extracted notes.
If that job fails after npm accepts the version, verify the registry version and use **Re-run failed jobs**.
If a partial GitHub release already exists, inspect it and attach any missing asset from the original
run. Never rebuild a published version or move its tag.
