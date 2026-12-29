# Connect a plugin to Chat Relay

Your plugin says what happened. Chat Relay decides whether it reaches Discord, where it goes and how it looks.
Neither plugin needs the other. Without Chat Relay your plugin works the same and nobody hears the announcement.
Without your plugin Chat Relay has one event fewer.

> **Version:** Chat Relay 2.2.x and older ignore `chatRelay` and log nothing about it. While your users may still run
> one of them, [offer both forms](#support-older-versions).

## Example

A statistics plugin announces what a player built during a session. Return one `chatRelay` object from your
controller plugin, beside anything else it returns:

```js
// controller.js
export default async function({controller}) {
    let announce;

    controller.handle(SessionEnded, async (session, src) => {
        await saveSession(session); // Your plugin's own work comes first.
        const instance = controller.instances.get(src.id);
        if (instance) { announce?.(instance, session); }
    });

    return {
        chatRelay: {
            events: {
                session_ended: {
                    subscribe: send => { announce = send; },
                    template: "{player} built {built} and removed {removed} (score {score})",
                    variables: {score: session => session.built - session.removed},
                },
            },
        },
    };
}
```

Discord shows `[Dev One] Ada built 1,250 and removed 50 (score 1,200)`. `SessionEnded` and `saveSession` stand for
your plugin's own message and storage. A plugin written as a class sets `chatRelay` as a property.

`{player}`, `{built}` and `{removed}` are fields of `session`, so they need nothing more. Only `{score}` is calculated.
If every variable is a field, an event is two lines:

```js
session_ended: {
    subscribe: send => { announce = send; },
    template: "{player} built {built} and removed {removed}",
},
```

| You write | Chat Relay does the rest |
| --- | --- |
| **`subscribe`**: Chat Relay calls it once, when it finds your plugin. Keep the `send` it gives you, and call `send(instance, data)` each time the event happens | Finds your plugin, starts and stops listening, and drops events of a server that is stopped, a template or has your plugin turned off |
| **`variables`**, only for calculated values: a name and a function that gets your `data` | Escapes, shortens and formats the values, and leaves a blank if a function fails. Only variables in your template or in `variables` can be shown. The rest of `data` is ignored |
| **`template`**: the default wording, with fields of your `data` in braces | The dashboard's editor and preview, and the admin's own wording |
| | The switch, the channels, permissions and rate limits |

`send` returns nothing, never throws and never makes you wait. After Chat Relay stops, it does nothing. You need no
error handling, no cleanup and no check for whether Chat Relay is installed.

### The two phases

There is one line between the plugins. You keep your half, and Chat Relay keeps the other.

| | Your plugin | Chat Relay |
| --- | --- | --- |
| **1. Register**, once when the controller starts | Has a `chatRelay` object. Its `subscribe` keeps `send` and does nothing else | Waits up to 30 seconds for your plugin to load, checks each event and subscribes to it once. A bad event is refused with its reason in the log, and the others still work |
| **2. Execute**, each time it happens | Finishes its own work, then calls `send(instance, data)` with the server's record from `controller.instances` | Decides whether the event is on, which channels it goes to and how it looks |

After you call `send`, your part is finished. You never learn whether, where or how often something was posted.

Do not call `send` inside `subscribe`. The controller is still starting, so nothing can be posted, and Chat Relay logs
it as a mistake. Do not make `subscribe` async either, because its cleanup would never run. That is logged too. What
happens before your plugin is registered is not announced later.

### Options of an event

<!-- generated: event options -->
| Option | Type | What it does |
| --- | --- | --- |
| `subscribe` (required) | `(send: Send<Data>) => void \| (() => void)` | Chat Relay subscribes once, when it finds your plugin. Keep the `send` it gives you for later. You can return a function that ends the subscription. |
| `template` (required) | `string` | The default wording, such as `{player} built {built}`. A name in braces is a field of your data. It is one line without a link or a mention. |
| `variables` | `Record<string, (data: Data) => Shown>` | Calculated values, by name. Each function gets your data. |
| `label` | `string` | The name in the dashboard. Without it, `session_ended` becomes "Session ended". |
| `description` | `string` | One line of help above the preview. |
| `example` | `Data` | One object like your data, for the preview. Without it, the preview shows each variable's name. |
| `defaults` | `EventDefaults` | What applies until an admin chooses. Without it, the event starts off, set to regular chat. |
<!-- end: event options -->

### Start an event switched on

Events start off. If yours is useful to everyone, choose what applies until an admin decides:

```js
defaults: {enabled: true, channel: "maintenance"},
```

<!-- generated: event defaults -->
| Option | Type | What it does |
| --- | --- | --- |
| `enabled` | `boolean` | Whether the event starts on. Without it, the event starts off. |
| `channel` | `"chat" \| "maintenance" \| "both"` | Where it goes. Without it, the regular chat channel only. An event for `maintenance` alone stays off until the admin has turned on separate maintenance channels, so it never starts in public chat. |
<!-- end: event defaults -->

An admin's saved choice always wins, including **Off**, and it survives restarts. Turn an event on by default only if
nobody would mind seeing it after they install your plugin. Chat Relay 2.2.1 and older did not save **Off**, so an event
that was only turned off there follows your default after an upgrade.

### Variables

Every template can use the base variables: `{instance_name}`, `{host_name}`, `{instance_version}`, `{instance_port}`,
`{instance_whitelist}`, `{instance_modpack}`, `{datetime}` and `{utctime}`. Do not declare these yourself. An admin
can also use `{content}`, which stands for your default wording.

- A function returns text or a number right away. An `async` function gives a blank.
- Numbers get separators and up to three decimals: `1250` becomes `1,250`. Round them yourself if you want fewer.
  `NaN` and `Infinity`, for example after dividing by zero, become a blank.
- Text over 100 characters is shortened. Links and full file paths become a blank. `5/10` and `AC/DC` are fine,
  so a relative path such as `saves/a.zip` is not caught. Do not send one.
- Colour and font codes of the game, such as `[color=red]`, are left out.
- Chat Relay shows your text as it is. Send a readable name such as "Iron plate" rather than `iron-plate`.

### Offer a variable to every template

An event's variables work in that event. If your plugin knows something about a server that is useful in any message,
offer it by name:

```js
chatRelay: {
    serverVariables: {
        display_name: instance => instance.config.get("server_list.display_name") || instance.config.get("instance.name"),
    },
},
```

A plugin named `server_list` then gives every template `{server_list.display_name}`, for chat, joins and all other
events. The admin finds it under **More variables**. Without your plugin it is a blank, so choose your own fallback as
above. The same rules apply as for [an event's variables](#variables).

### Everything you can return

<!-- generated: chatRelay options -->
| Option | Type | What it does |
| --- | --- | --- |
| `events` | `EventDefinitions<Events>` | What your plugin can announce, by name. |
| `serverVariables` | `Record<string, (instance: InstanceRecord) => Shown>` | Facts about a server that every template can use, by name. An admin writes `{your_plugin.name}`. Each function gets the server's instance record. |
<!-- end: chatRelay options -->

If you use TypeScript, check the object against the published types. They come with the
[development dependency](#install-chat-relay-for-development), and `import type` is gone from the compiled JavaScript, so
your plugin still runs without Chat Relay:

```ts
import type {ChatRelay, Send} from "@phidias0303/chat_relay/dist/node/contract.js";

interface Events {
    session_ended: Session; // What you pass to `send`. Use `undefined` for an event without data.
}

let announce: Send<Session> | undefined;

const chatRelay = {
    events: {
        session_ended: {subscribe: send => { announce = send; }, template: "{player} left"},
    },
} satisfies ChatRelay<Events>;
```

A misspelled event, option or field of your data is then a compile error. The names inside `template` are text, so only
Chat Relay checks those. Write `session_ended?: Session` for an event that you do not always offer. If your plugin
offers only server variables, use `ChatRelay` without `Events`. If you publish `.d.ts` files, they can mention Chat Relay. That
only matters to someone who type-checks against them, and never when your plugin runs.

If you do not want the package, copy
[`plugin-api.d.ts`](plugin-api.d.ts) into your plugin instead. A copy does not notice when the interface changes.

### Limits

<!-- generated: limits -->
| What | Limit |
| --- | --- |
| Events of one plugin | 32 |
| Variables that one plugin offers to every template | 16 |
| Variables of one event, and places its template uses one | 8 |
| Default template | 200 characters on one line, without a link or a mention |
| Text of one variable | 100 characters, then it is shortened |
| Label and description | 64 and 200 characters |
| Names | `lower_snake_case`, up to 64 characters. `core`, `chat_relay`, `constructor` and `prototype` are reserved |
| Messages | 5 at once, then 1 per second, for all enabled events of your plugin together. The rest are dropped |
<!-- end: limits -->

If your event can repeat quickly, combine or skip repeats in your plugin.

If something is wrong, Chat Relay's log on the controller says what:
`[Chat Relay] statistics: session_ended has no usable value for {plyer}, so it was left blank.`
With an `example`, a misspelled variable is reported as soon as your plugin loads.

## Rules

1. **Keep it optional.** Your users must never need Chat Relay. Leave it out of `dependencies`, `peerDependencies` and
   `optionalDependencies`, and never `require` its Lua module. Use it only
   [for development](#install-chat-relay-for-development): in your tests, and with `import type` in your plugin.
2. **Do your own work first.** Save your data, then announce it. If you must note something before saving, such as
   where the data came from, skip that when `announce` is not set. A failed lookup for an announcement must not stop the
   save.
3. **Give the link one owner.** If the plugin is large, put `chatRelay` and `announce` in one small class.
4. **Keep your own data and meaning.** Chat Relay never reads another plugin's Lua modules, storage or database. A
   feature such as grief detection belongs in its own plugin, which then announces what it found.
5. **Take the instance from the connection that sent the data**, as in the example. Never trust an instance ID in the
   data.
6. **Send only what everyone may read.** An admin can route any event to a public channel. Never include credentials,
   and think before you include a player's name.

## Data from the game

```text
Your Lua module → your instance plugin → your controller plugin → send ⇢ Chat Relay (if installed)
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
guarded import. Keep features that belong to another plugin in that plugin, and let it announce them as above.

## Install Chat Relay for development

Your plugin and Chat Relay are coupled while you develop and separate when they run. Add Chat Relay to
`devDependencies`. You get its types and test kit, and your users do not have to install it:

| | Installed for you | Installed for your users |
| --- | --- | --- |
| `devDependencies` | Yes | **No** |
| `optionalDependencies` | Yes | Yes, by default. "Optional" only means that a failed install is tolerated |
| Optional peer dependency | No, it needs a development dependency too | No, but it can cause version conflicts |

With `optionalDependencies`, your users would also download Chat Relay and its Discord library, possibly as a second
copy beside the one they run.

Pin one exact version, without `^` or `~`, and commit your lockfile:

```sh
npm install --save-dev --save-exact @phidias0303/chat_relay@X.Y.Z
```

The pin fixes what you build and test against. It does not limit which version your users run. When you update it and
something no longer fits, your compiler or tests fail before your users notice.

### Let Dependabot propose updates

A pin catches a change only when someone updates it. On GitHub, Dependabot can open a pull request for each new version:

1. Add this to `.github/dependabot.yml` on your default branch. If the file has an npm entry for the same directory
   already, extend that entry instead of adding a second one, and leave out `allow`, which would stop its other updates.

   ```yaml
   version: 2
   updates:
     - package-ecosystem: npm
       # The folder with your package.json and lockfile.
       directory: "/"
       schedule:
         interval: weekly
       # Without this, Dependabot updates your other packages too.
       allow:
         - dependency-name: "@phidias0303/chat_relay"
   ```

2. Make sure that your CI runs on `pull_request`, installs with `npm ci`, and runs the type check and the
   [contract tests](#test-your-plugin).
3. Require those checks in your branch rules, so that an update that does not fit cannot be merged.

If such a pull request fails, your users are not affected yet. Read the [changelog](../CHANGELOG.md), then change your
plugin in the same pull request. Dependabot proposes stable releases only, unless you pinned a prerelease.

## Test your plugin

Test your half of the [two phases](#the-two-phases). Chat Relay has a small kit for this, which reads your plugin with
its own code. It comes with the [development dependency](#install-chat-relay-for-development).

```js
// contract.test.js
import assert from "node:assert/strict";
import {test} from "node:test";
import {connect} from "@phidias0303/chat_relay/dist/node/contract.js";

test("registering: Chat Relay accepts the event", async () => {
    const {plugin} = await startPlugin();
    const {events, problems} = connect("statistics", plugin);
    assert.deepEqual(events, ["session_ended"]);
    assert.deepEqual(problems, []);
});

test("executing: a finished session is reported for its server", async () => {
    const {plugin, server, endSession} = await startPlugin();
    const {calls, problems} = connect("statistics", plugin);
    const session = {player: "Ada", built: 1250, removed: 50};
    await endSession(session);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].instance, server);
    assert.deepEqual(calls[0].data, session);
    assert.deepEqual(problems, []);
});
```

`startPlugin` stands for your own setup. It returns what your controller entrypoint returns, a server's record and a way
to make the event happen.

| `connect(name, plugin)` returns | |
| --- | --- |
| `events` | The names of the events that Chat Relay accepts |
| `calls` | Each time your plugin called `send`, as `{event, instance, data}` |
| `problems` | What your plugin did wrong in either phase |
| `stop()` | Disconnects your plugin, as when the controller stops. Call it at the end of a test if your `subscribe` starts something, such as a timer, and returns a function that ends it |

Do not test channels, defaults, wording or how many messages appear. Those are Chat Relay's half, and its own tests cover
them. Also run your tests without connecting anything, because your plugin must work the same without Chat Relay.

The kit comes with its types. It reads only `chatRelay`, so test the [first form](#support-older-versions) yourself
while you offer both.

## Where this design comes from

| Precedent | What we take from it |
| --- | --- |
| [OSGi whiteboard pattern](https://docs.osgi.org/whitepaper/whiteboard-pattern/) | Participants make themselves available in a shared registry, which handles their coming and going. Here that registry is Clusterio's list of loaded plugins. |
| [PlaceholderAPI for Minecraft](https://wiki.placeholderapi.com/developers/creating-a-placeholderexpansion/) | Each plugin supplies its own named values. The core only fills them into text. |
| [Paper `softdepend`](https://docs.papermc.io/paper/dev/plugin-yml) | An optional plugin adds functionality. Only a hard dependency can stop yours from loading. |
| [Jenkins optional dependencies](https://www.jenkins.io/doc/developer/plugin-development/optional-dependencies/) | Touch another plugin's code only after checking that it is installed, and keep that code apart. |
| [Factorio `remote.interfaces`](https://wiki.factorio.com/Tutorial:Script_interfaces) | Between Factorio mods, check that an interface exists before calling it. |

In object-oriented terms, both sides depend on a small agreed shape and never on each other. That is dependency
inversion. Your plugin offers the object, and Chat Relay reads it if it is there.

## Admin controls

1. Load both controller plugins and open **Chat Relay → Settings → Notifications**. Select a plugin name
   to expand its events. The example above is **Session ended** under **Statistics**. Events start off
   unless their plugin chose otherwise. Closing a group keeps its routes and unsaved edits.
2. Select the pencil beside the event to open it in **Templates**. You can also search the sidebar to
   reveal matching events inside closed groups. Use `{content}` for the original text or insert one of the
   event's variables. Events without variables can use fixed wording. The shared layout switch works
   like it does for built-in notifications. There is no live test button for plugin events.
   Viewing the sample does not contact Discord or emit an event.
3. Return to **Settings** and check **Regular**, **Maintenance** or both for the event.
   With a single channel, only **Regular** appears. Clear all boxes to turn the event off.
   Review and save. Invalid assignments suppress delivery.
   Maintenance must be distinct and verified on the same server as the
   instance’s regular channel or, if empty, the saved default server.

The existing controller config read and update permissions apply. Disabled
or removed providers disappear on reload. Their saved settings remain
available for a later reinstall. Disabling the controller or instance provider
stops delivery. Enabling a previously unloaded plugin requires a restart.
The dashboard saves only the changed event keys. With single-channel routing,
enabled events use chat and the maintenance preference is remembered.
Up to 256 saved events can be on or remember a maintenance route. Inherited defaults
and events turned off without a saved maintenance route do not count.
At the limit, you can still turn off an inherited default. If it uses both channels,
choose **Turn off both** or undo that edit with **Restore both** before saving.
When Clusterio loads its config, a saved entry that cannot be used becomes **Off** and the others are kept.
An event without a saved entry follows its plugin's default. Without a default it is off.

Use [settings export and import](seeding.md) to transfer choices. An import changes only the events
in this entry. Every other event keeps its saved choice, or follows its plugin's default without one.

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

To send an event to both channels in this file, set `maintenance` and `both` to true.

A saved template stays available when its provider returns. It is used
while every variable in it still exists. If you drop one, Chat Relay sends your default message until an admin reviews
the template. A variable exists when it is in your default template or in `variables`, so list the ones that admins may
use even if your own wording does not. Fixed wording needs a review once the event has variables.

## What will not break

- A plugin written for one version of Chat Relay keeps working in every later one until a new major version. New
  options are always optional, and none is renamed or changes its meaning.
- A plugin written for a newer version works on an older one that has `chatRelay`. Options it does not know are ignored,
  and an event with an unknown `defaults` value starts off.
- [`plugin-api.d.ts`](plugin-api.d.ts) and the tables on this page are generated from the code. A change to the public
  interface that is not in them fails the checks of a pull request.
- The tests include frozen plugins for each form, and those must keep giving exactly the same messages.

## Support older versions

Chat Relay 2.2.x reads only the first form, `chatRelayV1`. Later versions prefer `chatRelay` and use the first form
when it is missing or has no usable event. To support both, return both. They can share `announce`, and an admin's
saved wording survives the change while the variables in it keep their names. The first form is also the only one with icons.

```js
return {
    chatRelay: {/* as in the example */},
    chatRelayV1: {
        events: [{
            name: "session_ended", label: "Session ended", description: "Builds when a player leaves.",
            message: "{player} built {built}", sample: {player: "Ada", built: 30},
        }],
        subscribe(emit) {
            announce = (instance, {player, built}) => (
                emit(instance, "session_ended", {player, built}).catch(() => {})
            );
            return () => { announce = undefined; };
        },
    },
};
```

### Optional prototype icons

The fourth argument to the `chatRelayV1` emitter is a read-only map of icon
references keyed by text field. The first three arguments stay the same.
An older v1 relay simply uses the text. No extra dependency or separate
Discord permission is necessary.

For example, a Surface Export integration could offer a separate event for
a public item summary. This example uses fixed demonstration values and
leaves the existing completion announcement unchanged.

```js
// Add this declaration to `events`.
const cargoEvent = {
    name: "cargo_summary",
    label: "Export cargo summary",
    description: "Announce a public cargo item after export.",
    message: "Exported {item} ({tier})",
    sample: {item: "Iron plate", tier: "Rare"},
};

// Use only a verified instance and fields approved for public display.
await emit(instance, cargoEvent.name, cargoEvent.sample, {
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

### Version 1 contract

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
  are dropped. The controller logs the first drop and warns again only after
  the provider has regained all five slots. For each event, it warns once if
  the data does not match the sample and once if the escaped message is too
  long. These two warnings reset when the controller restarts. Delivery is
  best effort. A completed call is not a receipt.
- Only the enabled provider's controller API receives its emitter. The control
  link exposes display data only. There is no generic remote emit endpoint.
  The emitter accepts a running, non-template instance record and checks the
  instance plugin setting when the provider has an instance entrypoint.
  Clusterio controller plugins share a trusted process. This API cannot sandbox
  a malicious installed plugin or establish the origin of an export inside
  the provider. The provider is responsible for authorizing the source action.
