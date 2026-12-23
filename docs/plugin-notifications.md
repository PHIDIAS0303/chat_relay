# Plugin notifications

A controller plugin can offer outbound text events through its existing Clusterio
entrypoint. Both plugins can run independently. No extra bot, token, package
dependency or instance network message is needed.

## Surface Export example

The [Surface Export provider](https://github.com/solarcloud7/clusterio-surface-export/pull/507)
announces a stored platform export with the fixed text `Surface export finished`.
It keeps platform names and export data private. This simplified example uses
the same event key and a plain text message.

```js
// In the provider's controller entrypoint
let publish;
const chatRelayV1 = {
    events: [{
        name: "export_finished",
        label: "Surface export finished",
        description: "Announce completed exports.",
        message: "Surface export finished",
        sample: {},
    }],
    subscribe(emit) {
        publish = emit;
        return () => { if (publish === emit) publish = undefined; };
    },
};

// After successful storage, use the verified source and keep delivery best effort.
function announceExport(instance) {
    void publish?.(instance, "export_finished", {}).catch(() => logger.warn("Announcement unavailable"));
}

return {chatRelayV1};
```

Pass the current instance record from the controller's instance manager after
checking the export's originating connection and assignment. Never forward
an arbitrary instance ID, download URL, file path, player data or credential.
The dashboard uses the provider's declared examples. It never receives a live payload to preview. A saved override remains available when its provider returns. Changing field names or types restores the provider's original message until an admin reviews the new fields. The provider API remains `chatRelayV1`.

With the default template the example reads
`[Dev One] Surface export finished`.

## Optional prototype icons

The fourth argument to the `chatRelayV1` emitter is a read-only map of icon
references keyed by text field. The first three arguments stay the same.
An older v1 relay simply uses the text. No extra dependency or separate
Discord permission is necessary.

For example, a Surface Export integration could offer a separate event for
a public item summary. This example uses fixed demonstration values and
leaves the existing completion announcement unchanged.

```js
// Add this declaration to chatRelayV1.events.
const cargoEvent = {
    name: "cargo_summary",
    label: "Export cargo summary",
    description: "Announce a public cargo item after export.",
    message: "Exported {item} ({tier})",
    sample: {item: "Iron plate", tier: "Rare"},
};

// Use only a verified instance and fields approved for public display.
await publish?.(instance, cargoEvent.name, cargoEvent.sample, {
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
