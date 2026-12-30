# Testing and releases

## Checks

The [CI workflow](../.github/workflows/ci.yml) defines when each check runs. Its package job
extracts the save module from the tested tarball and runs it under Lua 5.2. Syntax errors,
runtime errors and failed assertions stop publication.

To block merges as well, require pull requests and passing status checks in a GitHub ruleset
for `main`. Select the Lua lint, workspace test, package, visual and changelog checks from a
completed PR run. The release workflow alone cannot enforce branch protection.

The `test` check builds against the supported Clusterio release. When moving the `@clusterio`
development versions in `package.json`, update `CLUSTERIO_REF` in [ci.yml](../.github/workflows/ci.yml)
to match. `test-clusterio-master` runs the same steps against Clusterio's `master` branch on the newest
Node LTS. It warns of upcoming breakage and may fail without blocking a merge or release. Leave it out
of the required checks.

Use Node 24, the pnpm version in `package.json`, Lua 5.2 and Docker Compose with Linux containers.

```sh
pnpm install --frozen-lockfile
pnpm run docs:check
pnpm run lint
lua5.2 test/player-events.lua
lua5.2 test/print-commands.lua
pnpm run test:package
pnpm test --coverage
```

`test:package` builds via `prepack` and installs `dist/chat_relay.tgz` in a clean container.
The consumer pins Clusterio to the development versions and resolves the plugin's production dependencies
as a new installation would. BuildKit caches the pnpm store on the same builder. The loader runs offline
as an unprivileged user with a read-only filesystem. It checks the plugin declaration, controller, instance,
CLI, save module, dashboard route and manifest bundle. The startup tests use the normal
install and a second install with `--no-optional`. They exercise the controller, dashboard
requests, player chat and research notifications without images. Two more containers share a temporary
database volume. A synthetic Asset Library catalog and fake emoji API exercise approval, a rate limit, an
interrupted upload, recovery after replacement, bot isolation and a second sync with zero uploads.
The test removes its own Compose project and volume. It does not start games or connect to Discord.

Unit coverage covers the root TypeScript files, `lib/` and `discord/`. Download the `unit-coverage`
artifact and open `index.html` for details. The dashboard has [separate browser tests](../README.md#dashboard-regression-tests).

### Codecov

The package job runs Vitest once. To reproduce its coverage and test reports locally, run
`pnpm test --coverage --reporter=default --reporter=junit --outputFile.junit=coverage/junit.xml`.
This writes LCOV to `coverage/lcov.info` and JUnit to `coverage/junit.xml`. No upload token is needed.

On pushes to upstream `main` and pull requests from branches in the upstream repository,
the Codecov job reads `CODECOV_TOKEN` from the GitHub environment named `secrets`.
It uploads test results even when an assertion fails. On a successful package check, it also
reports coverage and measures the built dashboard files without source maps.
Fork and Dependabot PRs still run the tests and skip the authenticated job.
The npm publishing environment is separate.

### Dependency updates

[Dependabot](../.github/dependabot.yml) checks pnpm dependencies and GitHub Actions on Mondays.
It groups minor and patch updates to development dependencies. Review major upgrades,
runtime dependencies and workflow actions individually.

Major updates to React, its types, Ant Design and its icons are ignored because the Clusterio web UI
provides those packages. Remove the matching `ignore` entry once the supported Clusterio release
adopts the new major.

Keep `@types/node` on the Node 24 line until the supported runtime changes. Review new Undici
majors manually. Before upgrading, verify that [the offline Discord tests](#requests-to-discord)
intercept requests from both Node’s `fetch` and the Discord REST client. Dependabot can still
propose minor and patch updates for both packages.

On the first update PR, check that the workspace build, unit tests and Windows browser tests run.
For pnpm updates, review the lockfile diff and confirm the package job passes its frozen install.
If a grouped update fails, use the failing check to isolate the incompatible package before merging.

### Requests to Discord

Use `discordTest` from `test/discord/fakeDiscord.ts` for a fresh `FakeDiscord`. The tests run the real discord.js
REST client. A fake gateway handles events and an Undici `MockAgent` intercepts HTTP requests. Plan each answer
before sending the request. Missing answers and validation failures fail the test even if Chat Relay catches the
error.

`test/noNetwork.ts` blocks requests through the default Undici dispatcher, including `fetch` and the Discord REST
client. This guard does not cover other network transports. Use a version of `undici` that installs the dispatcher
for both Node’s built-in `fetch` and `@discordjs/rest`. The tests check that the REST client sees the same mock
during a test and the same guard after cleanup. Probes use a loopback address in case interception fails.

Requests to `FakeDiscord` are checked against [api.json](../test/discord/api.json), a pinned excerpt of
[Discord's API description](https://github.com/discord/discord-api-spec). Add new operations to
`scripts/discord_api.mts` and run `node scripts/discord_api.mts` to regenerate it. Change `COMMIT` there to
update the source. `test/discord/apiCheck.ts` records where Discord's documentation differs from the preview
schema, including message length and command permissions. The excerpt checks the request shape. Real permissions,
upload limits and Discord's rendering still need separate checks.

### Controller tests

Import `it` from `test/controllerFixtures.ts` and name what the test needs. Each test gets a fresh one, which is cleaned
up also after a failure.

- `start` starts the controller plugin on a cluster in memory. `restart()` saves its settings to disk as Clusterio does
  and starts again with what is on disk.
- `discord` is the `FakeDiscord` that the controller connects to. `discord.messages` has what it shows.
- `bot` replaces the bot's own methods, for tests of what the controller asks of it.
- `clock` stands still until the test moves it with `vi.advanceTimersByTimeAsync`.
- `directory` is an empty folder. `start` uses it and the clock.

`demoPlugin()` in `test/demoPlugin.ts` is another plugin that offers one event. `settled()` in `test/settled.ts` yields
to the event loop for pending test messages. Await the specific result when timing matters.

Use `it.for` instead of `it.each`, which does not pass fixtures. Give a case that is `null` as `[null]`, because Vitest
otherwise shows it as `undefined` in the name.

`test/workflows.test.ts` follows an admin through several features in one test.

### Asset Library contract

`pnpm test` opens [synthetic icons](../test/fixtures/chat-relay-v1.json) with the
`@solarcloud7/clusterio-asset-library`. The tests compare generated PNGs,
inventory digests and catalog pixels, then exercise selection, previews and uploads.
They also check missing and ambiguous names and stale snapshots. The tests use
synthetic files and a fake Discord client.

To check both repositories, prepare the Asset Library workspace at the release that `package.json`
names, with its frozen install and plugin build. From Chat Relay, point `GRAPHICS_CHECKOUT` at that trusted checkout
and run the following commands in PowerShell.

```powershell
$env:GRAPHICS_CHECKOUT = (Resolve-Path ../clusterio-asset-library).Path
pnpm run test:graphics
Remove-Item Env:GRAPHICS_CHECKOUT
```

This builds Chat Relay, runs the catalog contract and compares both fixture files
with a fresh export. Both controller plugins load in Clusterio and read synthetic art from a
running asset service, where only the Factorio process is simulated. The test checks batch
enumeration, iron plate and Nauvis previews, native research artwork with an overhanging badge,
independence from unrelated export files, changed
settings, a service outage and pack removal over a virtual control link.

The Asset Library owns the generator at `test/fixtures/open-chat-relay.mjs`. To adopt an
intentional contract change, regenerate the JSON there, review it and copy the
same file to `test/fixtures/` here. Rerun the cross-repository check. Keep game
artwork out of the fixture.

#### Updating the shared reader

Runtime code uses the package root. The controller connects once and follows
each requested pack. Chat Relay checks the snapshot after reading pixels and
discards stale previews and upload plans. Without a publication, messages keep their text and sync has no artwork.

After the Asset Library publishes a reviewed version, use
`pnpm add --save-optional --save-exact @solarcloud7/clusterio-asset-library@<version>`. Review the
lockfile integrity and any version-specific release-age exception. Run
`pnpm install --frozen-lockfile`, `pnpm test`, `pnpm run test:package` and the
two-plugin check above.

`snapshot.getInventory` supplies unambiguous names and visual digests for the
requested categories. The digest includes the image dimensions and ignores RGB values
under fully transparent pixels. Preserve this identity across updates so that
existing application emojis can be reused. File integrity and publication
fingerprints remain separate checks.

Research uses `getNativeIcon` on the same snapshot and verifies its PNG against the digest
returned with that image. Keep the inventory digest for the capped icon. Check the snapshot
again after downloading either image and discard results if the mod pack changed.

### Two-tab settings tests

With Chromium installed, run `pnpm run test:concurrency`. The same tests run in the Windows
browser job and in `pnpm run verify`. The regular tests never use the development stack or a
Discord account. For a separately authorized local run, see [the localhost check](local.md#two-tab-check-on-localhost).

Each case loads the built plugin into an installed Clusterio controller on a temporary loopback port.
The controller has its own database, temporary administrator and synthetic instance records.
Two Chromium pages use separate control connections. The test reads the controller state
independently of the pages. Closing the test removes the temporary cluster.

In the early conflict, A saves while B has the review open. B must detect the change without
submitting a write. In the late conflict, B confirms first. Playwright holds its outgoing save
after the last read, waits for A to save and then releases B's original request. The controller
must reject that request. The next review must show A's value beside B's draft. Only another
confirmation may replace it. The suite also checks partial saves, identical edits, cancellation,
unrelated edits saved to disk and a third edit racing with cleanup of the temporary prefix.

#### Reuse in another plugin

The [controller fixture](../scripts/concurrency/controller.mjs) and [tab helper](../scripts/concurrency/tabs.mjs)
contain no Chat Relay selectors, requests or expected conflicts. Use them from a development checkout
with the same versions of `@clusterio/controller` and `@clusterio/lib`, or copy those two test files
into the other plugin's tests. The fixture also uses `undici` to block outbound fetches. Supply fake
data and isolate any other external clients the plugin uses. Both helpers stay outside the published
package. No change to Clusterio is required.

1. Build the plugin. Call `loadTestPlugins({example: process.cwd()})` once per Playwright worker.
   Use the plugin's registered name and absolute checkout path. Supply all required plugins together.
2. Call `withController(plugins, {settings, instances}, run)` per case with synthetic configuration.
   The callback gets the running controller, origin and temporary login. Keep these in memory.
3. Supply an adapter with `path`, `async ready(page)` and `classify(frame)`.
   Return a short label for each write and `undefined` for reads. Throw to block unexpected requests.
   Use labels that don't contain field values or credentials.
4. Exercise both pages. Check the stored value during the pause and after the response, check the next
   review, then confirm what the retry wrote. If unrelated fields should merge, assert that both survived.

For example, the plugin supplies its own review, save and storage helpers. The classifier
returns `"save"` for the request that needs to wait.

```js
await withTwoTabs(browser, cluster, adapter, async (a, b) => {
    await openBothReviews(a.page, b.page);
    await b.interleave("save", () => confirm(b.page), async () => {
        await saveAndWait(a.page);
        expect(await readStored(cluster.controller)).toBe(first);
    });
    await expectConflict(b.page);
    expect(b.writes).toEqual([{label: "save", result: "responseError"}]);
    expect(await readStored(cluster.controller)).toBe(first);
});
```

The label must match the classifier. The helper keeps subsequent frames in order and correlates
responses by request ID. A missing request fails the test. If A fails, B's held request stays
unsent. See the [settings adapter](../scripts/concurrency/settings.mjs) and
[browser cases](../visual/concurrency.spec.js) for complete examples.

### Full game tests

Run `pnpm run test:game` with Linux x86-64 containers. This integration test for
[#7](https://github.com/PHIDIAS0303/chat_relay/issues/7) is optional for pull requests and
[required before a release tag](#ship-a-version). It packs the checkout and uses the same
Dockerfile as the smoke test. The container runs as an unprivileged user with no external network,
no published ports, a read-only filesystem and disposable state in `/tmp`. It starts one Clusterio
controller, two host processes and two real headless games. A controller-only Discord stub lets the
test check per-channel delivery, gateway recovery and the autosave filename without credentials.
RCON sends GPS tags through chat and `/shout` on patched and unpatched saves. The test checks
the resulting Discord messages, the legacy **As typed** migration and original tags. With **Off**,
it checks that a ping alone sends nothing and that a mixed message keeps its text.
A powered lab finishes a technology and a silo launches a rocket on the patched save, to check their
event templates. Joins, deaths and achievements need a connected player, so unit tests cover those.
It also loads a small plugin from `ci/game/provider`, written only from the plugin guide.

Both game tests build with a unique temporary image tag. Each run removes its own tag on
success or failure, including when a cache or client check fails. A cleanup error fails the
check. Press Ctrl+C once to let the current Docker command finish and the harness clean up.
The Factorio volumes, other image tags and Docker build cache stay available for reuse.

On first use the [cache helper](../ci/game/test.mjs) downloads its pinned headless Factorio version from factorio.com into a named
Docker volume. Repeated runs on the same Docker engine reuse that installation read-only. To use an
existing volume, set `CHAT_RELAY_GAME_CACHE` to its name. The test expects
`<version>/bin/x64/factorio` at the volume root and never populates a supplied volume.
For example, in PowerShell with Surface Export's prepared cache, run

```powershell
$env:CHAT_RELAY_GAME_CACHE = "sx-rig-factorio-headless"
pnpm run test:game
```

For a manual CI run, select **Actions → Two-host game test → Run workflow** on main.
Hosted runners start with an empty cache. Ordinary PR jobs skip this download. Game binaries,
saves and temporary credentials stay outside the package and workflow artifacts.

### Player transfer and reconnect test

Run `pnpm run test:game:client` locally with a licensed Linux x86-64 Factorio 2.1.25
installation in an existing Docker volume. Set `CHAT_RELAY_CLIENT_VOLUME` to the
volume with `bin/x64/factorio` and `data/` at its root. The headless cache above
is separate. Both installations are mounted read-only. For example, in PowerShell

```powershell
$env:CHAT_RELAY_GAME_CACHE = "sx-rig-factorio-headless"
$env:CHAT_RELAY_CLIENT_VOLUME = "factorio-client"
pnpm run test:game:client
```

The test starts two disposable patched games sharing one test destination. A full
client on a private virtual display joins Dev One, accepts a switch to Dev Two,
connects again to Dev Two, then quits. Factorio reports both switches as
`switching_servers`. The second connection exercises same-instance matching.
The test checks the rosters and all four outgoing messages in order, including
online counts, then watches for extra posts for another 31 seconds.
The Discord stub captures delivery without credentials or network access.
The regular `test:game` and hosted workflow require only the headless build.

See [local operations](local.md) for deployment, verification and recovery.

## Rehearse a release

Run **CI → Run workflow** in Actions. This runs all checks, validates the version and notes and uploads
the tarball and `release-notes.md` together. A rehearsal never stages a package, even on a tag.
Select **Check npm trusted publishing** on upstream `main` to also test the OIDC exchange in
`npm-publish`. The check uses the npm CLI's verbose success message because an anonymous dry run
also exits successfully. It never prints the verbose log. An exchange confirms the workflow identity,
but only a live staging run can verify submission and provenance.

For a local rehearsal after `pnpm run test:package`, run `node ci/release.mjs` and inspect
`dist/release-notes.md`. Use `npm publish ./dist/chat_relay.tgz --ignore-scripts --tag rehearsal --dry-run`.

## Enable releases upstream

1. Confirm maintainer access to `@phidias0303/chat_relay` on npm. Reserve a new version for the release.
2. In GitHub repository settings, configure three environments:
   - `beta` — add maintainers as required reviewers for the **Approve beta** button.
   - `production` — add maintainers as required reviewers for the **Approve production** button.
   - `npm-publish` — leave without manual reviewers (gated by `beta` and `production` above) so the single Trusted Publisher entry handles both channels.
3. In [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/), authorize GitHub Actions for
   `PHIDIAS0303/chat_relay`, workflow `ci.yml`, environment `npm-publish`, with **direct publishing** enabled.
   Publishing uses OIDC without a stored npm token. Use npm 11.15 or newer on Node 24.
4. Set the upstream Actions repository variable `CHAT_RELAY_PUBLISH` to `true` to allow releases.

## Ship a version (Beta → Production in GitHub Actions)

1. Ensure `CHANGELOG.md` on `main` has a nonempty `## vX.Y.Z` section (e.g. `## v2.3.2`).
2. Open **Actions → CI → Run workflow** on `main`, enter `release_version` (e.g. `2.3.2`), and click **Run workflow**.
3. After `lua`, `test`, `package` and `visual` pass, the run pauses at **`approve-beta`**. Click **Review deployments → Approve and deploy** on `beta` to pack, smoke-test, publish `X.Y.Z-beta.N` to npm `@beta` with provenance, and create the GitHub pre-release.
4. Test the beta build on your servers. When ready (within 30 days), open the same run and click **Review deployments → Approve and deploy** on `production`.
5. `publish-production` runs the full **two-host game test**, packs and smoke-tests `X.Y.Z`, publishes `@latest` directly to npm with provenance, pushes tag `vX.Y.Z`, and creates the official GitHub release.

*(Tag-push releases via `git tag` + `git push` also remain supported through the `publish` job in `ci.yml`.)*

To check a version without publishing anything, run `pnpm run release:status 2.1.0` with an authenticated
GitHub CLI. It reports staging evidence, npm publication, the channel and the GitHub release separately.
Only npm can confirm an unpublished submission is still awaiting approval. Scheduled checks can be delayed.

Before a major release, or when raising a Clusterio peer version, check which
[compatibility code](compatibility.md) can go.

Merge the version bump and a matching, nonempty `## v2.0.0` section in `CHANGELOG.md` into main,
substituting the release version.

Before tagging, run the two-host game test on that commit. Select **Actions → Two-host game test →
Run workflow** on `main`, or run

```sh
gh workflow run game.yml --repo PHIDIAS0303/chat_relay --ref main
```

It passes when all three hold.

- The `game` job succeeds. A skipped job is not a pass.
- Its `pnpm run test:game` step logs
  `Verified two-host routing, hostile messages, gateway recovery and autosave filename`.
- The run's commit is the one you will tag. The workflow always tests the tip of `main`, so run it
  before merging anything else.

If it fails, fix the cause on main and repeat it before tagging. Tag CI neither runs nor checks this
test, so the maintainer confirms it.

Create and push **one** matching tag on that commit. Both `v2.0.0` and the historical `2.0.0` spelling
work. Only a newly created upstream tag can stage a release.

| Example tag | npm channel | GitHub release |
| --- | --- | --- |
| `v2.0.0` | `latest` | Stable |
| `v2.1.0-alpha.1` | `alpha` | Prerelease |
| `v2.1.0-beta.1` | `beta` | Prerelease |
| `v2.1.0-rc.1` | `rc` | Prerelease |

For example, install a candidate with `pnpm add @phidias0303/chat_relay@rc`.
To promote it, release a new stable version without the suffix. Review the version and channel before
approving the environment. A stable release moves `latest`.

1. After the required jobs pass, [**CI → publish**](../.github/workflows/ci.yml) publishes the tested tarball directly to npm with provenance and creates the matching GitHub release with the tarball and notes attached.
2. [**Finalize npm release**](../.github/workflows/finalize.yml) remains available on upstream `main` as automatic/manual recovery if a GitHub release was missed after an npm publication or for historical staged releases.

GitHub can [delay scheduled runs or disable them after 60 days of repository inactivity](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
To check immediately, run **Actions → Finalize npm release → Run workflow** on `main`. Leave the ID blank
to check all pending releases or enter the artifact ID from the stage summary. This workflow has no npm
publishing permission. Re-enable the schedule if GitHub disabled it.
If staging was interrupted, first check Staged Packages and the public registry for an existing submission.
If a partial GitHub release already exists, inspect it and attach any missing asset from the original
run. Never rebuild a published version or move its tag.
