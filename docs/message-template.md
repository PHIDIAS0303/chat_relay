Message template
========================

`chat_relay.message_template` in the controller config. Default: `[{instance_name}] {content}`.

| Placeholder | Replaced with |
|---|---|
| `{content}` | The line: a chat message, a player event, an autosave or a host or instance status update. Required. |
| `{instance_name}` | The instance name, or the host name for host connection alerts. |
| `{instance_version}` | Factorio version reported by the game, falling back to the configured version or release channel. |
| `{instance_port}` | The game's UDP port, including a port assigned automatically by the host. Falls back to the configured game port. |
| `{instance_whitelist}` | `Whitelist Only` when the whitelist is enabled or `Open` when disabled. Other access restrictions such as passwords still apply. |
| `{instance_modpack}` | Name of the mod pack loaded at startup. Until the instance reports it, Chat Relay uses the configured pack or the controller default when the instance inherits it. |
| `{host_name}` | Assigned host name, or `Unassigned` when unavailable. Host connection alerts use the host that connected or disconnected. |
| `{user}` | The player, in the templates for player chat, joins, leaves and kicks. |
| `{online}` | Players online after the event, in the templates for joins, leaves and kicks. |
| `{datetime}` | When the line was said, as a Discord timestamp. Same as `{datetime:t}`. |
| `{datetime:<style>}` | The same, in one of Discord's styles. |
| `{utctime:T}` | UTC clock, including seconds. `{utc:T}` also works. |

Include `{content}` before saving or sending a test. Clearing the field restores the default on save. If an older configuration contains a template without `{content}` or longer than 200 characters, the relay and CLI export use the default. Unknown placeholders appear as typed, including `{user}` and `{online}` in the shared template or for an event that does not offer them.

Use `**[{instance_name}]** {content}` to bold the instance name. Use `**{content}**` to bold the whole message.

For example, choose **Extended preview → Event template → Instance status** and enter

```text
[{instance_name}] {content}
Factorio {instance_version} · {instance_modpack} · {instance_whitelist}
Join at example.com:{instance_port}
```

Replace `example.com` with your public address. Only include a port in channels where you want to share it.
These four details also work in shared and player chat templates. Missing details and host-only alerts show
`Unknown`. The preview and Default test use sample values. A test for a specific instance uses its details.
Update the controller and hosts together to report the running pack. Changing the configured pack while the
game is running takes effect on the next start.

Player chat and /shout
----------------------

Under **Extended preview**, choose **Player chat** in **Event template** and enter a template to format player messages separately from notifications. For example, `[{host_name}] **{user}** › {content}` shows **Ada** in bold before her message. The preview uses a sample host. The live relay reads the assigned host from Clusterio.

When the override includes `{user}`, `{content}` contains only the message body. Without `{user}`, it includes the usual formatted sender and message. Item icons and GPS settings work in both cases. The override has the same 200-character limit and requires `{content}`.

Choose **Use message template** and save to clear the override. An empty or invalid stored override and older chat lines without a recognized sender use the shared template. Built-in notifications can use their own event templates.

Individual notifications
------------------------

Under **Extended preview**, open **Event template** and choose a built-in event. The selected example moves to the top of the preview. The **Custom** label means that event has its own format. **Player joins** and **Player leaves** can look different even when they share an on/off switch.

For example, set **Research Complete** to `[{instance_name}] **{content}**` to emphasize the announcement. The bold and italic buttons style `{content}`. Starting with an empty field copies the current shared template before applying the style. To include a time, type a timestamp placeholder in the event template.

**Player joins**, **Player leaves** and **Player kicks** also offer `{user}` and `{online}`. These templates may leave out `{content}` when they use at least one of the two. For example, `Welcome **{user}**! {online} online` posts `Welcome Ada! 5 online` with the name in bold. A leave or kick reason is part of `{content}`. If a host runs an older version of Chat Relay that does not report these values, a template that uses them gives way to the shared template for that event. Update the controller and hosts together.

Every other override requires `{content}`. Each accepts up to 200 characters. Clearing it with **Use message template** restores inheritance. Review and save to apply your edits. Changing the format leaves the notification switch, artwork and channel routing alone. **Send test** uses the chosen event's draft format and its saved route, even if the notification is disabled.

Plugin notifications such as Surface Export still use the shared template.

Editing templates
------------------------

Press Enter to put part of a message on a new line. Internal line breaks and blank lines stay together in one Discord message, up to the normal message size limit. The editor accepts up to 200 characters.

Open **Extended preview** to insert placeholders, adjust time and pings or use **Reset template** to restore the default in the draft. Closing the preview keeps your edits. Review and save to apply them.

With no text selected, the placeholder buttons insert a missing field with spacing or move the cursor to the existing field. Selecting text replaces it. You can still type repeated fields deliberately. The editor warns when a value will appear more than once.

**Time** changes the shared template. To include a timestamp in a separate player chat template, type a time placeholder there. Choose **Discord** for local time, **UTC** for fixed time, or **Off** to remove the standard prefix. Existing two-clock templates still work. To show both clocks manually, enter

```text
{utctime} UTC - {datetime}
[{instance_name}] {content}
```

Timestamp styles
------------------------

**Extended preview** shows chat and every notification type with mock data. The examples use your draft template, including line breaks. The achievement card uses the game's **Getting on track** image when available. Open **Send test** to choose a real saved route for one notification.

[Desktop preview](images/web-preview-1040.png) · [Mobile preview](images/web-preview-390.png)

Hover over or focus the info icon beside **Time** to see both sets of formats. If your template has custom timestamp placement, edit the text directly or select a placeholder to replace it. The preset buttons are disabled to preserve custom formatting. Click a time button to add a prefix like `{datetime:T} - [{instance_name}] {content}`. Choosing another format replaces that prefix. With two clocks, selecting a relative format updates the Discord clock and keeps UTC absolute. Other formats update their own clock. Select text first to replace it instead. Older templates using `{servertime}` now use UTC.

Both clocks accept every style below and default to `t`. Discord renders `{datetime}` in each reader's time zone and language. UTC is fixed text in 24-hour English (UK) format. Relative time (`R`) uses a live Discord timestamp for both clocks. See [Discord's reference](https://docs.discord.com/developers/reference#message-formatting).

For a shared reference, try `[{instance_name}] {utctime:T} UTC • {datetime:R} {content}`. When Autosaves is on, the content includes the completed save filename, for example `_autosave2.zip`. The time comes from the completion event even if Discord delivery is delayed.

| Style | Example |
|---|---|
| `t` | 14:32 |
| `T` | 14:32:05 |
| `d` | 09/12/2026 |
| `D` | December 9, 2026 |
| `f` | December 9, 2026 at 14:32 |
| `F` | Wednesday, December 9, 2026 at 14:32 |
| `s` | 09/12/2026, 14:32 |
| `S` | 09/12/2026, 14:32:05 |
| `R` | 5 minutes ago |
