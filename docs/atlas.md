# Optional Atlas map previews

**Upgrading from 2.2.0 or 2.2.1?** Maps come back if you chose **Coordinates** to stop them and kept an authorized share. Clusterio saves defaults too, so Chat Relay cannot distinguish that choice from the default.

In **Templates → Player chat**, choose **Coordinates** and turn **Map** off for coordinates only. Turn it on (the default) to attach a map when authorized. Without Atlas or attachment permission, Discord gets coordinates only. **Off** and **As typed** never request maps. The dashboard checks for a configured share on a saved chat route and uses sample artwork. Atlas checks the actual share at delivery. Sending a sample notification never contacts Atlas.

A chat line or shout can contain several locations. Discord gets all the coordinates and at most one 512 × 512 JPEG, centered on the first valid ping, covering 64 × 64 game tiles. The image is a snapshot. It can reveal nearby builds, so authorize only an area everyone in the destination channel may see.

## Setup for one co-op area

1. Run the Atlas plugin with the active-world heartbeat and the [private ping service](https://github.com/solarcloud7/clusterio-atlas) on the same save. Atlas and Chat Relay must share a compatible Clusterio instance process. The Atlas plugin publishes the save UUID on that instance. Chat Relay stamps pings before queueing them. Older hosts send coordinates only.
2. Give the bot **Attach Files** on the regular chat channel. The map uses the existing chat route, never the maintenance channel.
3. Set these controller environment variables and restart the controller. Keep the token in the deployment's secret store. Never put it in the URL, chat template, browser, seed file or exported settings.

| Variable | Value |
| --- | --- |
| `CHAT_RELAY_ATLAS_URL` | Full private endpoint, e.g. `http://127.0.0.1:9101/v1/ping` within the same network namespace. Otherwise use a private HTTPS reverse proxy. |
| `CHAT_RELAY_ATLAS_TOKEN` | The same secret as `ATLAS_PING_TOKEN` |
| `CHAT_RELAY_ATLAS_SHARE` | Approved share ID |
| `CHAT_RELAY_ATLAS_INSTANCE` | Decimal instance ID |
| `CHAT_RELAY_ATLAS_WORLD` | Exact save UUID from Atlas |
| `CHAT_RELAY_ATLAS_CHANNEL` | Discord chat channel ID as a decimal string |

Only this route can request a map. The client waits up to two seconds including the attachment permission check. It allows two outstanding requests and a burst of two per channel, refilling one every two seconds. Missing data, a stale or denied request, or an unavailable service leaves the normal coordinates intact. A channel change or bot rotation during rendering cancels the old delivery. Switching to Off strips the coordinates and keeps the accompanying chat.

Turning off **Map** stops requests without a restart. To revoke the share independently, stop the private service and rotate its secret. Already delivered Discord attachments remain visible.
