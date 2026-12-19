# Checking Chat Relay in Discord Web

These Discord Web captures show FactoBot relaying sample chat from **Ada**
on **Dev One**. We used Chat Relay's formatter, verified application emojis
and a saved Atlas image from a copy of a factory. Both demos check how Discord
displays player messages without starting a game or requesting a live map.

## Compare a change in Discord Web

Use an isolated Discord server and channel for development, such as
**Chat Relay E2E → #visual-review**. Keep the live cluster routes unchanged.
CI checks the payloads and the dashboard with test doubles. Only Discord
Web shows how the client renders those payloads.

1. Use a test instance routed to the review channel. Verify the destination
   before sending. Use the same bot, exported pack, settings and test input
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

## Inline icons

![Ada asks for a processing unit on Nauvis with two inline icons in Discord Web](images/discord-inline.jpg)

Try `Bring [item=processing-unit,quality=legendary] to [planet=nauvis]` in a test game.
Chat Relay looks up the instance's exported mod pack and the bot's verified
[application emoji mappings](item-icons.md). The screenshot shows the base icon fallback.
A [synced quality variant](item-icons.md#optional-quality-variants) replaces
that icon with a single badged image when enabled.
An explicit planet link needs no map service and triggers no map request.

## Optional GPS map

![Ada pings a display panel assembler on Nauvis with the factory map below the message](images/discord-atlas.jpg)

The example uses `Check the display panel assembler [gps=-163.5,-24.5,nauvis]`.
Chat Relay places the verified Nauvis emoji beside the coordinates. Atlas draws
the crosshair over the assembler and includes nearby belts for context.
For your own test, choose a recognizable machine inside an approved area.

1. The Atlas instance plugin supplies the save identity. Chat Relay records it when the game queues the message.
2. With **Map preview** enabled, Chat Relay checks the route, save, age and Discord attachment permission before requesting a map for the first valid ping.
3. The [private Atlas provider](https://github.com/solarcloud7/clustorio-atlas/pull/63) checks the configured share and renders terrain with live building and floor data. It receives the point and routing metadata. The chat text and Discord bot token stay out of that request.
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
| Fallback | Disable badges, try an unmapped item and try a ping without a provider. Names and coordinates should remain readable. With pings **Off**, only the accompanying chat should remain. |

For public review, capture only the relevant bot messages. Exclude unrelated
chat, account details, invite links and private map areas. Label simulated
previews separately from Discord Web captures.
