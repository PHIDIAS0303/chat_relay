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
the tarball and `release-notes.md` together for 14 days. A rehearsal never stages a package, even on a tag.
Select **Check npm trusted publishing** on upstream `main` to also test the OIDC exchange in
`npm-publish`. The check uses the npm CLI's verbose success message because an anonymous dry run
also exits successfully. It never prints the verbose log. An exchange confirms the workflow identity,
but only a live staging run can verify submission and provenance.

For a local rehearsal after `pnpm run test:package`, run `node ci/release.mjs` and inspect
`dist/release-notes.md`. Use `npm stage publish ./dist/chat_relay.tgz --ignore-scripts --tag rehearsal --dry-run`.
For an already published version, manual rehearsals add `--force` only alongside `--dry-run`.

## Enable releases upstream

1. Confirm maintainer access to `@phidias0303/chat_relay` on npm. Reserve a new version for the release.
2. The stage job targets the `npm-publish` GitHub environment. We recommend that the repository owner
   configure required reviewers and restrict release tags to maintainers.
3. In [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/), authorize GitHub Actions for
   `PHIDIAS0303/chat_relay`, workflow `ci.yml`, environment `npm-publish`. Leave direct publishing and
   dist-tag management unchecked. Staging uses OIDC without a stored npm token. Use npm 11.15 or newer
   on Node 24 and enable 2FA on the approving maintainer account.
4. Set the upstream Actions repository variable `CHAT_RELAY_PUBLISH` to `true` for all supported new
   release tags. Set an exact tag to restrict staging to one release, or remove the variable to pause new
   submissions. Changing this setting leaves previously staged packages available for approval.

## Ship a version

Merge the version bump and a matching, nonempty `## v2.0.0` section in `CHANGELOG.md` into main,
substituting the release version. Create and push **one** matching tag on that commit. Both
`v2.0.0` and the historical `2.0.0` spelling work. Only a newly created upstream tag can stage a release.

| Example tag | npm channel | GitHub release |
| --- | --- | --- |
| `v2.0.0` | `latest` | Stable |
| `v2.1.0-alpha.1` | `alpha` | Prerelease |
| `v2.1.0-beta.1` | `beta` | Prerelease |
| `v2.1.0-rc.1` | `rc` | Prerelease |

For example, install a candidate with `pnpm add @phidias0303/chat_relay@rc`.
To promote it, release a new stable version without the suffix. Review the version and channel before
approving the environment. A stable release moves `latest`.

1. After all four checks pass, **CI → stage** submits the tested tarball to npm with provenance.
2. Either npm maintainer can open [Staged Packages](https://docs.npmjs.com/staged-publishing/), compare
   the package, version, publisher, channel and SHASUM with the CI summary, and approve with 2FA.
   Reject any unexpected submission. Allow time for publication before the CI artifact expires in 14 days.
3. **Finalize npm release** checks every 15 minutes on upstream `main`. It skips pending approvals,
   rehearsals, failed staging runs and versions that already have a GitHub release or draft. It verifies
   the tag commit, npm package identity, channel and SHA-512 before attaching the tested tarball and
   notes. When several approvals land between checks, earlier versions on the same channel require
   evidence of a later publication and cannot replace the newer GitHub release as latest.

GitHub can [delay scheduled runs or disable them after 60 days of repository inactivity](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
To check immediately, run **Actions → Finalize npm release → Run workflow** on `main`. Leave the ID blank
to check all pending releases or enter the artifact ID from the stage summary. This workflow has no npm
publishing permission. Re-enable the schedule if GitHub disabled it.
If staging was interrupted, first check Staged Packages and the public registry for an existing submission.
If a partial GitHub release already exists, inspect it and attach any missing asset from the original
run. Never rebuild a published version or move its tag.
