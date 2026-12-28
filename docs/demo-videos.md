# Record a dashboard walkthrough

Use this when a short video will help a reviewer understand an interaction. The ordinary
tests run without a recorder, a GitHub account or a live Discord connection.

## Record and review

Use Node 24 and the pinned pnpm. Install dependencies with `pnpm install --frozen-lockfile`,
install Chromium with `pnpm exec playwright install chromium --only-shell` and install the
Codex Capture plugin with its Cirro runtime. The recorder uses the newest installed version
under `CODEX_HOME` (default `~/.codex`). Set `CAPTURE_ROOT` to a specific plugin version
directory containing `skills/` to pin it. The build also needs Git and tar.

Run one of these from the plugin checkout.

```sh
pnpm run demo notifications
pnpm run demo concurrency
```

Each run builds the committed `HEAD` in a temporary directory from a local Git archive.
Uncommitted edits and ignored files stay in the working copy. Use `--ref` with a trusted
local commit from the current branch's history to replay a particular revision. For example,
[the notification change](https://github.com/PHIDIAS0303/chat_relay/pull/95) used
`pnpm run demo notifications --ref 3328c97` and
[the two-tab test](https://github.com/PHIDIAS0303/chat_relay/pull/150) used
`pnpm run demo concurrency --ref 5a99c80`. The archive uses its own frozen lockfile with
`--offline --ignore-scripts`. The packages for that revision must already be in the pnpm store.
The build drops the caller's `node_modules/.bin` paths and `NODE_PATH` so missing tools surface.

- **Notifications** opens the dashboard fixture, clears the last regular override, selects
  Both and switches servers. It checks the destinations in the review and verifies that the
  fixture recorded no controller or instance saves.
- **Concurrency** runs two independent Chromium tabs on a disposable loopback controller.
  The video follows Tab B. While its write is held, Tab A saves `[East]`. The harness checks
  the rejected request, retained draft, new review and successful retry. It verifies both
  `[East]` and `[West]` on disk. The temporary controller and database are removed on exit.

Open the printed `review.html` in a browser. Watch the whole video and check the captions,
cursor, results and absence of private information. The automatic playback check samples
frames and duration. A human still needs to decide whether the video tells the right story.

Each take has a new ignored directory in `dist/demos/`. Keep `demo.webm`, `review.html`
and `evidence.json` together for review. The raw frames, input timing, screenplay and
encoder reports stay local for troubleshooting. A failed run creates no approval file.
After review, remove the take directory when you no longer need it. Keep receipts for
any GitHub writes.

## Preview a GitHub comment

```sh
pnpm run demo:share <take-directory> --pr 95
```

This prints a local preview. Use `--issue N` for an issue. Check the repository, number,
comment, revision and video checksum. Only with permission to post that exact comment,
repeat the command with `--approve` and the displayed ID. The ID changes with the target,
text, commit or video. Recording and CI never invoke this step.

Posting requires an authenticated GitHub CLI with `--attach` support and upload access.
The command checks the destination and PR head before staging the verified bytes. It
stops if GitHub redirects to another repository or issue. It posts just the comment and
WebM, then checks the returned comment for the attachment. The receipt in
`~/.clusterio-demos/receipts/` prevents an automatic retry after a lost response.
If a receipt says `pending`, check the thread for the upload before resolving it manually.

## Use with another plugin

Import `main` from [run.mjs](../scripts/demo/run.mjs) in your own pnpm script and call
`await main({example}, process.argv.slice(2))` from that repository. The runner uses the
current checkout's Git history, package manager, installed `@playwright/test` and output directory. The Chat Relay
adapter is loaded only by the Chat Relay entry point. A scenario supplies these fields.

- `title` describes one behavior. `build` is an array of pnpm arguments, such as
  `["run", "build"]`, executed in the isolated source directory.
- `async run({browser, source, film})` opens a synthetic fixture built from `source`.
  Block external requests and service workers. Supply a stable Chromium page, with the real
  browser clock, to `await film(page, async ({cue, click, pause}) => { ... })`. Choose a
  viewport with both dimensions divisible by four for even pixels at 1.5× scale. Keep setup,
  navigation, resizing and cleanup outside the take.
- Use `await cue(text)` for captions, `await click(locator)` for pointer actions and
  `await pause(milliseconds)` for reading time. Pick one cover with `{cover: true}`.
  An optional `focus` locator can set the center of a `zoom` or a `highlight`. Assert the
  result against the actual UI and state, then return the verified outcome as a sentence.

See the [two scenarios](../scripts/demo/chat-relay.mjs) for working examples.
Use only synthetic data. The raw capture includes visible pixels. For an optional sharing
command import `share` from [share.mjs](../scripts/demo/share.mjs), pass your own
`{repo: "owner/plugin"}` and print its returned preview. Keep that command separate.
