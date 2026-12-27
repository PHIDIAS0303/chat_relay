# Checking Chat Relay in Discord Web

These Discord Web captures show FactoBot relaying sample chat from **Ada**
on **Dev One**. We used Chat Relay's formatter, verified application emojis
and a saved Atlas image from a copy of a factory. Both demos check how Discord
displays player messages without starting a game or requesting a live map.

## Review dashboard screenshots

Run `pnpm run acceptance` and open the printed **review.html** link. For first-time setup,
use Node 24, `pnpm install --frozen-lockfile` and `pnpm exec playwright install chromium --only-shell`.

1. Select any screenshot to enlarge it. Check notifications, map pings, shared emojis and player moves.
2. Mark each group **Pass** or **Needs changes**. Copy the summary before closing the page.
3. Share just the HTML file for offline feedback. It includes sample data and images. Your notes stay in the browser.

The PNGs and captions are in `dist/acceptance/<id>/`. No cluster or Discord login is needed.
These are dashboard previews. Use the checks below for actual Discord rendering.

### Optional posting to Chat Relay E2E

Only the **publish** command sends messages. After all four groups pass, the checklist shows
`pnpm run acceptance:publish --approve <id>`. Run it from the checkout that generated the review.
It posts the four captions with their screenshots to **Chat Relay E2E → #change-log**.

- Set `CHAT_RELAY_CRE_CHANNEL` to that text channel’s **Copy Channel Link** URL.
- Supply `CHAT_RELAY_CRE_BOT_TOKEN` through your environment using a test bot with View Channel,
  Send Messages and Attach Files. Keep the token out of commands, reports and version control.
- Keep the generated files together and unchanged. The command checks the screenshots, captions and
  checklist before connecting. It verifies the destination before each post and prints message links.

Repeat runs skip matching posts recorded under `~/.chat-relay/acceptance/<channel-id>/` for this OS user.
Check Discord first if switching computers. If an upload is uncertain, stop other publishers and check
#change-log. If the message arrived, replace `pending` in the indicated receipt with its message ID.
Only if you confirm it never arrived, delete that one receipt. Then rerun the same command.

## Compare a change in Discord Web

Use an isolated Discord server and channel for development, such as
**Chat Relay E2E → #visual-review**. Keep the live cluster routes unchanged.
CI checks the payloads and the dashboard with test doubles. Only Discord
Web shows how the client renders those payloads.

For Research Complete, the [local Discord check](local.md#live-discord-check) tests an
existing route, verifies the uploaded PNG and compares it with a cropped message screenshot.
It requires an explicit live run. The screenshot comparison can run offline.

1. Use a test instance routed to the review channel. Verify the destination
   before sending. Use the same bot, mod pack catalog, settings and test input
   for both builds. For a map comparison, keep the save and coordinates fixed.
2. Send the same line from the test instance before and after the change.
   Check the two messages in Discord Web at the same zoom, theme and width.
   Compare inline spacing, wrapping, image size and the position of the pin.
3. For a player demo, pass the same sample name and chat text through the
   formatter on both builds. Reuse the same attachment to compare rendering.
   The [game integration tests](../ci/game/run.mjs) use RCON, so Factorio
   reports the sender as `<server>`. Keep that attribution in routing tests.

Keep the Discord account session in the browser. Automated tests need no
personal login or live Discord channel.

## Research Complete

![Discord Web shows the mining drill and its blue productivity badge below the Research Complete title](images/discord-research.jpg)

This Mining productivity example uses a 260 × 260 PNG from Asset Library 0.10.0.
Check that the whole yellow plus sign is visible at the lower right. Other technologies
can have different dimensions. Compare the card with the dashboard preview at normal zoom.

## Inline icons

![Ada asks for a processing unit on Nauvis with two inline icons in Discord Web](images/discord-inline.jpg)

Try `Bring [item=processing-unit,quality=legendary] to [planet=nauvis]` in a test game.
Repeat with `[item=processing-unit]`. Both messages should show the same
[verified base icon](item-icons.md#choose-a-destination) and item name,
with no badge or quality label.
An explicit planet link needs no map service and triggers no map request.

## Optional GPS map

![Ada pings a display panel assembler on Nauvis with the factory map below the message](images/discord-atlas.jpg)

The example uses `Check the display panel assembler [gps=-163.5,-24.5,nauvis]`.
Chat Relay places the verified Nauvis emoji beside the coordinates. Atlas draws
the crosshair over the assembler and includes nearby belts for context.
For your own test, choose a recognizable machine inside an approved area.

1. The Atlas instance plugin supplies the save identity. Chat Relay records it when the game queues the message.
2. With **Coordinates** selected and **Map** on, Chat Relay checks the route, save, age and Discord attachment permission before requesting a map for the first valid ping.
3. The [private Atlas provider](https://github.com/solarcloud7/clusterio-atlas/pull/63) checks the configured share and renders terrain with live building and floor data. It receives the point and routing metadata. The chat text and Discord bot token stay out of that request.
4. Chat Relay rechecks the route and posts the coordinates with at most one 512 × 512 JPEG covering 64 × 64 tiles. If the provider is absent or the request times out, a valid chat route still gets the coordinates.

The provider is a separate installation. Start with **Coordinates** and follow
the [Atlas setup guide](atlas.md) only for an area everyone in the channel may see.
Combining an item link and GPS in the same line exercises both paths.

## What to verify

| Check | Evidence |
| --- | --- |
| Local automation | Run `pnpm run verify` for the package, tests and dashboard. Run `pnpm run test:game` for isolated two-host routing with a Discord stub. Neither requires a personal Discord session. |
| Live routing | Use a dedicated test instance and channel. Send from the game, check the intended channel and confirm no duplicate delivery. A replay alone cannot establish routing. |
| Client appearance | Open the bot message in Discord Web. Check item spacing, one icon per item, the planet label, readable coordinates and the map marker. At narrow widths check wrapping and clipping. |
| Fallback | Try an unmapped item and a ping without a provider. Names and coordinates should remain readable. With **Map** off, keep the coordinates without an image. With pings **Off**, only the accompanying chat should remain. |

For public review, capture only the relevant bot messages. Exclude unrelated
chat, account details, invite links and private map areas. Label simulated
previews separately from Discord Web captures.
