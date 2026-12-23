# Connect a plugin to Chat Relay

Your plugin says what happened. Chat Relay decides whether it reaches Discord, where it goes and how it looks.
Neither plugin needs the other. Without Chat Relay your plugin works the same and the announcement goes nowhere.
Without your plugin Chat Relay has one event fewer.

## Rules

1. **Keep it optional.** Leave Chat Relay out of `package.json`. Never import it or `require` its Lua module.
2. **Announce facts.** Send a named event with a few plain values. Leave channels, wording, mentions and emojis to
   Chat Relay and the admin.
3. **Give the link one owner.** One small object knows about Chat Relay. The rest of your plugin calls that object.
4. **Keep your own data.** Your plugin stores it, calculates it and defines what it means. Chat Relay never reads
   another plugin's Lua modules, storage or database.
5. **Publish from the controller.** Game data reaches your controller plugin through your own instance plugin.
6. **Never wait on an announcement.** Delivery is best effort. A failure must not stop or undo your plugin's work.

| Your plugin owns | Chat Relay owns |
| --- | --- |
| When the event happens | Whether the event is on. New events start off. |
| The event name, its fields and a sample | The channel: regular, maintenance or both |
| Checking the values and who may cause the event | The admin's template and the preview |
| Which values are safe to show | Escaping, mentions, rate limits and the bot |

## Example

A statistics plugin announces what a player built during a session. This class is the only code that knows an
announcement can be delivered.

```js
// announcer.js
export class Announcer {
    #emit;
    #logger;

    events = [{
        name: "session_ended",
        label: "Player session summary",
        description: "Builds and removals when a player leaves.",
        message: "{player} built {built} and removed {removed}",
        sample: {player: "Ada", built: 30, removed: 5},
    }];

    constructor(logger) {
        this.#logger = logger;
    }

    // Chat Relay calls this if it is installed. Return a function that undoes it.
    subscribe(emit) {
        this.#emit = emit;
        return () => { if (this.#emit === emit) { this.#emit = undefined; } };
    }

    // Safe to call at any time. Without Chat Relay it does nothing.
    async announce(instance, name, fields, icons) {
        try {
            await this.#emit?.(instance, name, fields, icons);
        } catch {
            this.#logger.warn("Announcement unavailable");
        }
    }
}
```

Return the object from your controller entrypoint as `chatRelayV1`. Chat Relay looks for that name on each loaded
controller plugin. You register nothing and wait for nothing.

```js
// controller.js
import {Announcer} from "./announcer.js";

export default async function({controller, logger}) {
    const announcer = new Announcer(logger);

    controller.handle(SessionEnded, async ({player, built, removed}, src) => {
        await saveSession(player, built, removed); // Your plugin's own work comes first.
        const instance = controller.instances.get(src.id);
        if (instance) { void announcer.announce(instance, "session_ended", {player, built, removed}); }
    });

    return {chatRelayV1: announcer};
}
```

With the default template Discord shows `[Dev One] Ada built 30 and removed 5`. `SessionEnded` and `saveSession`
stand for your plugin's own message and storage.

Take the instance from the connection that sent the data, as above. Never forward an instance ID, URL, file path or
credential from the payload. An admin can route any event to a public channel, so send only what everyone there may read.

For a production example see the
[Surface Export provider](https://github.com/solarcloud7/clusterio-surface-export/pull/507). It announces a finished
export with fixed text and keeps platform names private.

## Data from the game

```text
Your Lua module → your instance plugin → your controller plugin → Announcer ⇢ Chat Relay (if installed)
```

Send game data over your own channel with Clusterio's `api.send_json`. Do not `require` another optional plugin's
module at the top of yours. When that plugin is missing, `require` itself raises an error, so checking its result
with `if` comes too late and **the save does not load**.

If your module keeps state in `storage`:

- Create it inside an event handler. Factorio replaces `storage` with the saved copy after the module has loaded, so
  tables created at the top of the file are lost
  ([Factorio: Storage](https://lua-api.factorio.com/latest/auxiliary/storage.html)).
- Use `player.index` as the key, not the player object. Asking Factorio for the same object again can return a
  different Lua value, and then the lookup finds nothing.

## When Chat Relay uses another service

The same rules apply in the other direction. Artwork and maps are optional, so each has one adapter that returns
nothing when its service is missing: [`lib/graphics.ts`](../lib/graphics.ts) for the Asset Library and
[`lib/atlas.ts`](../lib/atlas.ts) for Atlas. The relay then sends text.

To add another service, write an adapter in the same shape. Load a package only through `optionalDependencies` and a
guarded import. Keep features that belong to another plugin in that plugin and use `chatRelayV1`.

## Check both cases

Before you release, confirm that:

- without Chat Relay installed, your plugin loads and its own work succeeds
- with Chat Relay installed and the event off, nothing is sent
- with the event on, the message arrives once in the chosen channel
- when `emit` fails, your plugin's own work still succeeds

## Where this design comes from

| Precedent | What we take from it |
| --- | --- |
| [OSGi whiteboard pattern](https://docs.osgi.org/whitepaper/whiteboard-pattern/) | Participants make themselves available in a shared registry, which handles their coming and going. Here that registry is Clusterio's list of loaded plugins. |
| [PlaceholderAPI for Minecraft](https://wiki.placeholderapi.com/developers/creating-a-placeholderexpansion/) | Each plugin supplies its own named values. The core only fills them into text. |
| [Paper `softdepend`](https://docs.papermc.io/paper/dev/plugin-yml) | An optional plugin adds functionality. Only a hard dependency can stop yours from loading. |
| [Jenkins optional dependencies](https://www.jenkins.io/doc/developer/plugin-development/optional-dependencies/) | Touch another plugin's code only after checking that it is installed, and keep that code apart. |
| [Factorio `remote.interfaces`](https://wiki.factorio.com/Tutorial:Script_interfaces) | Between Factorio mods, check that an interface exists before calling it. |

In object-oriented terms, your plugin depends on a small interface that it implements itself, never on Chat Relay.
That is dependency inversion. An `Announcer` that nobody has subscribed to acts as a null object.

## Optional prototype icons

The fourth argument to the `chatRelayV1` emitter is a read-only map of icon
references keyed by text field. The first three arguments stay the same.
An older v1 relay simply uses the text. No extra dependency or separate
Discord permission is necessary.

For example, a Surface Export integration could offer a separate event for
a public item summary. This example uses fixed demonstration values and
leaves the existing completion announcement unchanged.

```js
// Add this declaration to the Announcer's events.
const cargoEvent = {
    name: "cargo_summary",
    label: "Export cargo summary",
    description: "Announce a public cargo item after export.",
    message: "Exported {item} ({tier})",
    sample: {item: "Iron plate", tier: "Rare"},
};

// Use only a verified instance and fields approved for public display.
await announcer.announce(instance, cargoEvent.name, cargoEvent.sample, {
    item: {category: "item", id: "iron-plate"},
    tier: {category: "quality", id: "rare"},
});
```

With a verified iron plate emoji, Discord shows the icon just before
**Iron plate**. The plain preview and text fallback read
`[Dev One] Exported Iron plate (Rare)`. The provider supplies readable labels.
Chat Relay uses base item icons. Quality references stay text-only under the
current base-icon policy. No quality artwork is provisioned.

- References contain only `category` (`item` or `quality`) and a prototype
  `id` of 1–128 ASCII letters, digits, underscores, hyphens or dots. A leading
  dot or consecutive dots are invalid. Malformed references, extra field
  names and references on numeric fields are ignored.
- The relay checks the source and route before consulting its verified
  cache for the current instance pack and connected bot. It prefers the
  destination server's emoji, then an application emoji. Missing, expired
  or stale mappings leave the label intact. If icons would push the content
  or formatted message over its size limit, the relay uses text.
- The provider receives no emoji IDs, markup, files or credentials. The
  lookup never reads a user-supplied URL, uploads images or modifies the registry.
  Raw Discord markup and Factorio tags in text fields stay literal.

## Admin controls

1. Load both controller plugins and open **Chat Relay → Settings → Notifications**.
   Find **Surface export finished** under **surface_export**. New events start off.
2. Open **Templates** and select the plugin event to edit and preview its message. Use `{content}` for the original text or insert one of the declared fields, such as `{plugin.item}`. Events with no fields can use fixed wording. The shared layout switch works like it does for built-in notifications. There is no live test button for plugin events.
   Viewing the sample does not contact Discord or emit an event.
3. Return to **Settings** and enable the event. With separate routing, choose **Regular**, **Maintenance**
   or **Both**. Review and save. Off and invalid assignments suppress delivery.
   Maintenance must be distinct and verified on the same server as the
   instance’s regular channel or, if empty, the saved default server.
   For both destinations, set `maintenance` and `both` to true in the event entry.

The existing controller config read and update permissions apply. Disabled
or removed providers disappear on reload. Their saved settings remain
available for a later reinstall. Disabling the controller or instance provider
stops delivery. Enabling a previously unloaded plugin requires a restart.
The dashboard saves only the changed event keys. With single-channel routing,
enabled events use chat and the maintenance preference is remembered.
To free one of the 256 saved slots, disable the event and select **Regular**
or remove an obsolete entry from a fresh settings export and import it again.
Invalid saved maps are reset to all off when Clusterio loads its config.

Use [settings export and import](seeding.md) to transfer choices. This entry
replaces the whole plugin notification map, so start with a current export
to preserve other providers. Omitting the field leaves it unchanged.

```json
{
  "version": 1,
  "controller": {
    "plugin_notifications": {
      "surface_export.export_finished": {"enabled": true, "maintenance": false}
    }
  }
}
```

A saved template stays available when its provider returns. Changing field names or types restores the provider's
original message until an admin reviews the new fields.

## Version 1 contract

- Expose `chatRelayV1.events` and synchronous `subscribe(emit)` with a cleanup
  function. Keep subscription and cleanup fast. A missing or rejected provider
  does not stop built-in chat.
- Use lowercase identifiers beginning with a letter, followed by letters,
  digits or underscores, up to 64 characters. The identifiers `core`,
  `chat_relay`, `constructor` and `prototype` are reserved. Duplicate names
  invalidate the provider's batch. Declare up to 32 events per provider,
  256 across the controller.
- Use a label up to 64 characters and single-line description and message
  up to 200 characters each. The sample declares up to eight named fields
  and their types. Each field must appear in braces in the message. Pass
  exactly those keys and types to `emit`. Text is limited to 100 characters
  per value. Numbers must be safe integers. Escaped content is capped at
  512 characters. Use only public, plain-text values.
- Chat Relay validates the source and escapes the text, disables Discord
  mentions and applies its own template, routing and rate limit. A provider
  can burst up to five events and earns one more per second. Excess events
  are dropped. Delivery is best effort. A completed call is not a receipt.
- Only the enabled provider's controller API receives its emitter. The control
  link exposes display data only. There is no generic remote emit endpoint.
  The emitter accepts a running, non-template instance record and checks the
  instance plugin setting when the provider has an instance entrypoint.
  Clusterio controller plugins share a trusted process. This API cannot sandbox
  a malicious installed plugin or establish the origin of an export inside
  the provider. The provider is responsible for authorizing the source action.
