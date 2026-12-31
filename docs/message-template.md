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
| `{plugin_name.variable}` | A value that another plugin [offers to every template](plugin-notifications.md#offer-a-variable-to-every-template). It is blank while the plugin is not loaded. |
| `{host_name}` | Assigned host name, or `Unassigned` when unavailable. Host connection alerts use the host that connected or disconnected. |
| `{user}` | The player, in player chat, joins, leaves, kicks, deaths, achievements, transfers and reconnects. |
| `{online}` | Players online after a join, leave or kick. For transfers and reconnects this counts players at the destination. |
| `{datetime}` | When the line was said, as a Discord timestamp. Same as `{datetime:t}`. |
| `{datetime:<style>}` | The same, in one of Discord's styles. |
| `{utctime:T}` | UTC clock, including seconds. `{utc:T}` also works. |

Include `{content}` in the shared layout. Clearing the field restores the default on save. If an older configuration contains a shared layout without `{content}` or longer than 200 characters, the relay and CLI export use the default. Unknown placeholders appear as typed, including `{user}` and `{online}` in the shared template or for an event that does not offer them.

Select text or place the cursor inside a variable and choose **Inline code** beside Bold and Italic. The button adds a backtick on each side. For example, `` `{ship_name}` arrived at {destination_instance} `` shades just the ship name. Click inside the code and choose **Inline code** again to remove the backticks. Style individual fields when possible. The full `{content}` message may already contain backticks that end the code span early.

Use `**[{instance_name}]** {content}` to bold the instance name. Use `**{content}**` to bold the whole message.

For example, choose **Templates → Instance status**, enter the following text and turn off **Use shared layout**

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

In the **Templates** tab, choose **Player chat** and enter a template. Turn off **Use shared layout** to write the entire message yourself. For example, `[{host_name}] **{user}** › {content}` shows **Ada** in bold before her message. The preview uses a sample host. The live relay reads the assigned host from Clusterio.

For chat and `/shout`, include `{message}` or `{content}` within the 200-character limit. `{message}` always gives you the text alone, including item icons and any visible GPS coordinates. For example, `Radio · {message}` leaves out the sender. Use `{user}` to place the sender yourself.

Existing `{content}` templates keep their behavior. When the override includes `{user}`, `{content}` contains only the message body. Without `{user}`, it includes the usual formatted sender and message.

Choose **Restore default** and save to clear the override. An empty or invalid stored override and older chat lines without a recognized sender use the shared template. Built-in notifications can use their own event templates.

Individual notifications
------------------------

Choose an event in **Templates**. Search by name or variable, or use the shortcut in **Settings → Notifications**. The preview updates as you type. **Preview all events** compares the result across the cluster. Editing wording leaves the notification switches and routes alone.

The icon on the left follows your draft in **Settings**. A green check means **On**, an empty circle means **Off**, and an amber triangle flags a channel that is missing, skipped or could not be verified. Hover over a row or focus it with the keyboard for details. On a small screen, choose a template to see the details below the list.

An event warns if even one of its selected destinations is missing. For example, if Dev One has a maintenance channel and Dev Two needs one, the warning names Dev Two. Instances set to **Off** are excluded.

With detection enabled, **Player transfer** shows **On** when joins and leaves share a verified channel across different instances. **Player reconnect** needs a verified channel in common on the same instance. If joins use Regular and leaves use both channels, a missing maintenance channel warns on **Player leaves**. Both paired events can still work through Regular.

**Custom** marks saved wording. A yellow dot marks unsaved edits, including changes to player chat pings. Delivery changes take effect when you save.

| Message field | Use shared layout | Result with the standard layout |
| --- | --- | --- |
| Inherited default | On | [Dev One] Ada joined the game · 5 online |
| `Welcome {user}!` | On | [Dev One] Welcome Ada! |
| `Welcome {user}!` | Off | Welcome Ada! |

The editor shows the default message until you save your own. Opening an event or undoing your first edit leaves it inherited. A variable such as `{status}` changes with the event, so one template covers starts, stops and failed starts.

New edits start with **Use shared layout** on. To inherit future updates, choose **Restore default** or type the exact default wording with the switch on. The review shows **Default**. If you keep the switch off, the same words count as a custom message because they replace the whole layout.

**Edit layout** changes the prefix and clock for every inherited or wrapped message. **Back to event** returns to the previous draft. Use **Apply** to review changes from both Settings and Templates.

Each layer accepts up to 200 characters. Use `{content}` for the original sentence, including any leave or kick reason. A built-in notice can omit it if the template uses at least one variable from its row below. If an older host did not send a field the template needs, Chat Relay uses the shared layout with the original sentence.

| Event | Additional variables |
| --- | --- |
| Joins and leaves | `{user}`, `{online}`, `{action}` including any reason |
| Kicks | `{user}`, `{online}`, `{action}` including any reason, or `{reason}` for just the reason |
| Instance status, host connections | `{status}` |
| Autosaves | `{filename}`, the completed save name without its folder |
| Player deaths | `{user}`, `{cause}`, `{death_action}` including the cause when known |
| Achievements | `{user}`, `{achievement}` |
| Rocket launched | `{count}`, `{rocket_noun}` for rocket or rockets |
| Research Complete | `{technology_name}` for the base name, `{technology_level}` for the completed level, or `{research}` for the name and “at level” wording |
| Player transfer | `{user}`, `{from_instance}`, `{to_instance}`, `{online}` |
| Player reconnect | `{user}`, `{to_instance}`, `{online}` |

If a kick has no reason or a technology has no level, the corresponding field is blank and the rest of your wording stays. The preview shows these cases when you use the field. Level zero displays as `0`. A numbered name such as “Automation 2” keeps its number when the technology has no separate level.

Saved `{technology}` templates still show “Mining productivity 6” for level 6. The picker offers `{technology_name}` (“Mining productivity”) and `{technology_level}` (“6”) separately.

For plugin events, **Custom variables** lists fields supplied by that event. **Variables** and **More variables** hold the shared choices. An event without variables can use fixed text. A saved template with the longer spelling, such as `{plugin.item}`, keeps working. See [Connect a plugin to Chat Relay](plugin-notifications.md).

Older plugins supply plain text. The editor adds backslashes where Discord would otherwise apply formatting. If the result would exceed 200 characters, the editor shows `{content}` for the complete original message.

If Chat Relay can’t refresh plugin events, the editor keeps your draft visible and makes plugin templates read-only. It checks again when the controller reconnects. You can also select **Retry** without reloading the page.

**Send test** uses saved routes and your current draft, even when the alert is disabled. From **Shared layout**, the test uses the original event message. From an event, the test uses its active formatting. Chat, transfers, reconnects and plugin events are preview-only.

### Transfers and reconnects

**Settings → Player joins and leaves → Detect transfers and reconnects** is on by default. Chat Relay waits up to five seconds after a departure or 30 seconds for an explicit server switch. A join that arrives first waits up to two seconds. A match at a different instance announces a transfer. A return to the same instance announces a reconnect. A join followed by a departure from the same instance remains a short visit.

Only a channel or thread receiving both events sees the combined message. Other destinations keep their own join or leave. The count and instance details describe the destination. A later action by the same player may release a pending notice early. Known delayed events and events without identity stay separate. Pending events exist only in memory. Turn detection off to restore immediate announcements.

Editing templates
------------------------

Press Enter to put part of a message on a new line. Internal line breaks and blank lines stay together in one Discord message, up to the normal message size limit. The editor accepts up to 200 characters.

Open **Chat Relay → Templates** to insert placeholders, adjust time and pings or use **Reset layout** to restore the default in the draft. Switching tabs keeps your edits. Review and save to apply them.

Variables turn green in the text and on their buttons when used. Hover over a variable in the text to highlight its value in the Discord preview. Select an unused variable to insert it at the cursor or replace the selection. Select an active one to remove every occurrence from this field. The timestamp format controls still change the style. You can type repeated fields deliberately.

**Time** changes the shared template. To include a timestamp in a separate player chat template, type a time placeholder there. Choose **Discord** for local time, **UTC** for fixed time, or **Off** to remove the standard prefix. Existing two-clock templates still work. To show both clocks manually, enter

```text
{utctime} UTC - {datetime}
[{instance_name}] {content}
```

Timestamp styles
------------------------

The preview below the editor shows the selected event with mock data. Select **Preview all events** to see player chat and every notification type. The examples use your draft, including line breaks. The achievement card uses the game's **Getting on track** image when available. Open **Send test** to choose a real saved route for one notification.

[Desktop preview](images/web-preview-1040.png) · [Mobile preview](images/web-preview-390.png)

Hover over or focus the info icon beside **Time** to see both sets of formats. If your template has custom timestamp placement, edit the text directly or select a placeholder to replace it. The preset buttons are disabled to preserve custom formatting. Click a time button to add a prefix like `{datetime:T} - [{instance_name}] {content}`. Choosing another format replaces that prefix. With two clocks, selecting a relative format updates the Discord clock and keeps UTC absolute. Other formats update their own clock. Select text first to replace it instead. Older templates using `{servertime}` now use UTC.

Both clocks accept every style below and default to `t`. Discord renders `{datetime}` in each reader's time zone and language. UTC is fixed text in 24-hour English (UK) format. Relative time (`R`) uses a live Discord timestamp for both clocks. See [Discord's reference](https://docs.discord.com/developers/reference#message-formatting).

For a shared reference, try `[{instance_name}] {utctime:T} UTC • {datetime:R} {content}`. The default autosave message is `Autosave complete · {filename}`. Use `{filename}` alone for a name like `_autosave2.zip`, or `💾 {filename}` to keep the earlier look. On older hosts, a missing filename variable falls back to the original sentence. The time comes from the completion event even if Discord delivery is delayed.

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
