# Checking Chat Relay in Discord Web

These screenshots show two messages that FactoBot originally sent from Dev One.
We replayed the original message text and attachment in an isolated test server
and captured the results in Discord Web. The crops show only the bot messages.
The replay checks client rendering. It does not exercise a new game event or
make a new Atlas request.

## Inline icons

![Discord Web showing a processing unit, a Legendary badge and Nauvis inline in one message](discord-inline.jpg)

Try `Bring [item=processing-unit,quality=legendary] to [planet=nauvis]` in a test game.
Chat Relay looks up the instance's exported mod pack and the bot's verified
[application emoji mappings](item-icons-plan.md). With **Show quality badges** on,
the example uses three icons. With it off, the tier name stays visible.
An explicit planet link needs no map service and triggers no map request.

## Optional GPS map

![Discord Web showing Nauvis coordinates and an Atlas map centered on a rail junction](discord-atlas.jpg)

Try `[gps=66,-24,nauvis]` only if that point is inside an approved test area.
Otherwise use coordinates in your own approved area. The pictured save is a demo.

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
| Client appearance | Open the bot message in Discord Web. Check item spacing, explicit quality, the planet label, readable coordinates and the map marker. At narrow widths check wrapping and clipping. |
| Fallback | Disable badges, try an unmapped item and try a ping without a provider. Names and coordinates should remain readable. With pings **Off**, only the accompanying chat should remain. |

For public review, capture only the relevant bot messages. Exclude unrelated
chat, account details, invite links and private map areas. Label simulated
previews separately from Discord Web captures.
