# Event definitions

A controller owns one [catalog](catalog.ts). Its registry starts with the built-ins in
[definitions.ts](definitions.ts).
Discovery registers compatible providers in that same registry and disposes their registrations
when the controller stops. The dashboard uses the built-in catalog and plain provider metadata.
No provider code goes to the browser.

## Adding a built-in

1. Define the event in its own file. See the [test notice](../../test/events/labReading.ts) for a
   template with a new numeric field and [join.ts](join.ts) for a host-supplied sentence. Choose a
   stable ID and settings suffix, variables, default template, route and representative example.
2. Import it and add it to the tuple in [definitions.ts](definitions.ts). Order controls the editor
   and settings. Clusterio builds its message and configuration schemas at startup.

For a notice carried by ChatEvent, use `InstanceEvent<typeof wire>`. Declare the payload fields
with TypeBox in the event file. Reuse shared schemas such as `playerWire` when repeating a key.
Fields are optional to support older hosts. Controller-only events omit `wire`. The registration
covers an event arriving on the existing link. A new Factorio trigger would need its own producer.

Compose readers from [variables](../variables/). An unavailable value uses its missing policy.
Explicit absence uses null and keeps the template. Zero is a value. Legacy visibility hides the
field from the picker and hints while keeping it usable in saved templates. Default templates must
reference registered variables. Saved overrides tolerate an unloaded provider and render a blank.

Run `pnpm exec vitest run test/events test/lib/eventRegistry.test.ts` for the isolated build,
settings round trip, test send, fake delivery and registry checks. Preserve frozen expectations
unless a compatibility change has been agreed.

## Rendering and compatibility

The typed handle creates a new context for each destination. A single context shares raw reads between
the default, body and layout. Format each occurrence independently. The layout receives the body as
opaque content and cannot read event-only variables. The original host sentence remains available if
a required field was never reported.

[Provider adapters](provider.ts) translate validated fields from both public plugin forms. Preserve
the existing public [plugin API](../pluginApi.ts) and closed response schemas. Keep subscription
lifetime, instance identity checks, authorization and rate limiting in the controller. An icon hint
identifies a prototype. Only the relay can select the destination's emoji.

The descriptor contains strings for samples and field examples. The wire projection restores v1
integer types and refreshes clock-dependent wording from the examples without calling the provider.
