# Event definitions

A controller owns one catalog. Its registry starts with the built-ins in [catalog.ts](catalog.ts).
Discovery registers compatible providers in that same registry and disposes their registrations
when the controller stops. The dashboard uses the built-in catalog and plain provider metadata.
No provider code goes to the browser.

## Adding a built-in

1. Define the event in its own file, following [join.ts](join.ts) for a simple notice. Choose a stable
   ID and settings binding. The suffix is part of the persisted configuration. Use a paired binding
   only for wording that relies on the original events' permissions and routes.
2. Compose shared readers from [variables](../variables/). Keep event-only readers with the event.
   Return values in their declared kinds. An unavailable value uses the field's missing policy.
   Explicit absence uses null and keeps the template. Zero is a value. Legacy visibility keeps an
   existing variable available in saved templates while hiding it from the picker.
3. Supply a representative example and register the definition in catalog order. Check the descriptor,
   settings round trip, preview, older-host fallback and fake transport. Run the characterization and
   registry suites. Changes to frozen expectations require a deliberate compatibility decision.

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
