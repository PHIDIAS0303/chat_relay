# Chat Relay engineering workflow

Keep small fixes lightweight. For a review, report findings in priority order with evidence and a recommended next step. Leave changes for an implementation request.

## Start with the target

- Read the relevant parts of README.md, docs/testing-and-releases.md and .github/workflows/ci.yml. Check the branch, remotes, pending edits, issue and PR head before working. Preserve unrelated edits, attachments and credentials.
- Verify the current base on PHIDIAS0303/chat_relay. With write access, use upstream feature branches and PRs. When contributing from a fork, compare against the upstream base.
- Start each independent change from the current upstream base. If a change depends on another PR, identify that dependency and target its branch explicitly. Verify each PR on its own before testing a combined build.
- For multi-step work, state the intended outcome, how to verify it and how to undo any live change. Reuse prior authorization within its scope. Keep local deployment, PR creation, merging, tagging and npm publication distinct.
- Keep each fix and its tests on the branch that will ship it. If a combined deployment exposes a bug, carry the fix back to its owning branch and retest the combined result.

## Verify in proportion to risk

- Use Node 24 and the pnpm pin in package.json. Start clean installs with `pnpm install --frozen-lockfile`. Run focused checks while iterating, then `pnpm run lint`, `pnpm run build` and `pnpm test` before handoff for code changes.
- Before changing behavior, capture what works today in a focused characterization test. For a bug, reproduce the reported failure on the original revision, then run the same test after the fix. Record what failed and what now passes.
- Identify the relevant boundary cases before implementation. Consider empty and invalid input, values at and just beyond limits, older saved settings, partial exports and unavailable services. Check what the user sees and what is persisted or sent.
- For interactive changes, exercise keyboard edits within existing text, paste, cancel, confirmation and recovery where applicable. Check the next action after normalizing, truncating or rejecting an edit. Verify that drafts cause no unintended writes.
- Share formatting and validation between previews and runtime where practical.
- For dashboard changes run `pnpm run test:visual` on Windows with Chromium. Inspect desktop and narrow layouts. Review any screenshot differences before updating baselines.
- For save module changes run `lua5.2 test/player-events.lua` and `lua5.2 test/print-commands.lua`. Before deployment or release run `pnpm run test:package` with Docker. The package smoke test does not run Factorio or contact Discord.
- Review the full intended diff, including new files, for accidental secrets, unrelated changes and line-ending churn. Never print tokens, raw configuration or private chat.

## Before opening a code PR

- Ask an independent review agent to examine the exact diff against its target and try to reproduce failures the author missed. Give the reviewer the intended behavior, scope and test results. Request findings with evidence and severity. If an agent is unavailable, perform a separate review pass and disclose the limitation.
- Reproduce confirmed bugs in a failing test, fix them on the owning branch and rerun affected checks. Ask the reviewer to recheck fixes that change behavior.
- For affected integrations, verify that CI exercises the intended dependency versions and test with optional components absent.

## Review Discord visuals

- Use **Chat Relay E2E (CRE) → #visual-review** in the existing signed-in **Discord Web** tab for development demos and PR screenshots. Follow the [visual review checklist](docs/discord-visual-review.md#compare-a-change-in-discord-web). Use test doubles in CI.
- Treat a live demo and a PR screenshot as separate tasks. Use live channels such as `#factobot` only when explicitly requested. Verify the server and channel before each authorized send, keep live routes unchanged and reuse an existing CRE post when possible.
- For a replay, use the same bot, message, emoji IDs and attachments. Verify the post and wait for images to load. If Discord Web cannot access CRE, ask for help instead of switching to a personal desktop session or another server.
- Crop to the bot message. Check for private details before sharing. Save the screenshot as `docs/images/discord-<subject>.jpg` and embed it in the PR with descriptive alt text. Verify that the image loads without a Discord login.

## Deploy and recover

- Read docs/local.md for the Surface Export stack. Confirm the target, active plugin path, current build, game status and player counts. Stage the tested package and preserve a restorable copy before stopping services. Limit interruptions to affected services.
- Verify controller health, loaded plugin, served dashboard assets, connected hosts and each affected game with a read-only RCON query. For live message tests, use only an authorized destination. Record any untested behavior.
- If verification fails, check actual state before retrying. Restore the previous plugin and original service state when needed. Verify recovery with the same checks.

## Hand off and release

- Link the issue, follow the PR changelog template and check CI for the exact revision under review. Record any difference between the PR and the deployed build.
- Follow docs/testing-and-releases.md for release gates. After an uncertain submission, inspect the workflow, npm staged package, public registry and GitHub release before retrying. Identify the specific approval needed and provide the package, version, channel and checksum once available.
- Verify the published artifact and release against the tested package. Use the documented manual finalizer if the schedule lags. Preserve the original tag and artifact.
- Close with the relevant issue, branch and SHA, PR and checks, deployment and release status, remaining risks and next action. For lengthy work, keep this summary with the issue or PR when authorized.
