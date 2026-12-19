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
| `pnpm run test:game` | Run the [optional isolated two-host test](testing-and-releases.md#full-game-tests). |
| `pnpm run deploy:local` | Run preflight and verification, stage the packed plugin and replace the running copy. **Interrupts both games.** |
| `pnpm run deploy:verify` | Check the running installation, allowing online players. |
| `pnpm run deploy:rollback run-XXXXXX` | Restore a saved copy by operation ID, retaining the displaced copy under a new ID. **Interrupts both games.** |

Use a reviewed checkout, check for unrelated changes and schedule a quiet window. Anyone can join
between the final player query and shutdown. Normal live notifications may fire during restarts.
These commands never change channel assignments or publish packages.

## How deployment works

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
