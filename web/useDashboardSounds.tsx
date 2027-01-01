import {useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent} from "react";
import {MutedOutlined, SoundOutlined, WarningOutlined} from "@ant-design/icons";
import {Switch, Tooltip} from "antd";
import {DashboardAudio} from "./dashboardAudio.js";

const preference = "chat_relay.dashboardSounds";

function readPreference() {
	try {
		return localStorage.getItem(preference) === "on";
	} catch {
		return false;
	}
}

// Listen for actual edits, not key presses. Navigation, shortcuts and paste have no typing sound.
function isTyping({target, nativeEvent}: FormEvent) {
	if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) { return false; }
	// A revealed bot token becomes a text input but retains autocomplete="new-password".
	if (target.type === "password" || target.autocomplete.endsWith("password")) { return false; }
	if (!(nativeEvent instanceof InputEvent) || !nativeEvent.isTrusted || nativeEvent.isComposing) { return false; }
	return ["insertText", "insertLineBreak", "deleteContentBackward", "deleteContentForward"]
		.includes(nativeEvent.inputType);
}

// Virtual Ant options expose role="option" only through their combobox's active descendant.
function hasActiveChoice(input: Element) {
	const id = input.getAttribute("aria-activedescendant");
	const option = id && input.ownerDocument.getElementById(id);
	return Boolean(option && option.matches('[role="option"]:not([aria-disabled="true"])'));
}

export function useDashboardSounds() {
	const [enabled, setEnabled] = useState(readPreference);
	const [failed, setFailed] = useState(false);
	const player = useRef<DashboardAudio>();
	const pendingOpen = useRef<number>();
	const supported = typeof AudioContext !== "undefined";

	useEffect(() => {
		function sync(event: StorageEvent) {
			if (event.key === preference || event.key === null) {
				setEnabled(readPreference());
				setFailed(false);
			}
		}
		window.addEventListener("storage", sync);
		return () => window.removeEventListener("storage", sync);
	}, []);

	function cancelOpen() {
		if (pendingOpen.current !== undefined) { cancelAnimationFrame(pendingOpen.current); }
		pendingOpen.current = undefined;
	}

	function release() {
		cancelOpen();
		player.current?.close();
		player.current = undefined;
	}

	useEffect(() => {
		if (enabled) { return release; }
	}, [enabled]);

	async function play(kind: "click" | "key") {
		let current: DashboardAudio | undefined;
		try {
			player.current ??= new DashboardAudio();
			current = player.current;
			await current.play(kind);
		} catch {
			// A late rejection after mute must not disable a newer player.
			if (current === player.current) {
				release();
				setFailed(true);
			}
		}
	}

	function change(next: boolean) {
		setFailed(false);
		setEnabled(next);
		if (next) { void play("click"); }
		try {
			localStorage.setItem(preference, next ? "on" : "off");
		} catch {
			// Storage may be blocked. Keep this visit's choice in memory.
		}
	}

	function onClickCapture({target, isTrusted}: MouseEvent) {
		if (!isTrusted || !(target instanceof Element)) { return; }
		const action = target.closest(
			'button, [role="button"], [role="tab"], [role="menuitem"], .ant-select-item-option'
		);
		const skip = '#cr-sounds, :disabled, [aria-disabled="true"], .ant-select-item-option-disabled';
		if (action && !action.matches(skip)) { void play("click"); }
	}

	// A channel with no lookup permission can still be cleared but cannot open a list.
	// Check the actual transition once the picker has handled the press.
	function playOnOpen(picker: Element | null | undefined) {
		if (!picker?.matches(':enabled[aria-expanded="false"]')) { return; }
		cancelOpen();
		pendingOpen.current = requestAnimationFrame(() => {
			pendingOpen.current = undefined;
			if (picker.isConnected && picker.getAttribute("aria-expanded") === "true") { void play("click"); }
		});
	}

	function onMouseDownCapture({target, isTrusted, button}: MouseEvent) {
		if (!isTrusted || button !== 0 || !(target instanceof Element)) { return; }
		// Both pickers open on mouse down. A native popup can consume the following click.
		if (target.matches("select:enabled")) { void play("click"); }
		playOnOpen(target.closest(".ant-select-selector")?.querySelector('[role="combobox"]'));
	}

	function onKeyDownCapture(event: KeyboardEvent) {
		const {target, key, altKey, isTrusted, repeat, nativeEvent} = event;
		if (!isTrusted || repeat || nativeEvent.isComposing || !(target instanceof Element)
			|| target.matches(':disabled, [aria-disabled="true"]')) { return; }
		if (target instanceof HTMLSelectElement) {
			if (key === " " || key === "Enter" || (altKey && key === "ArrowDown")) { void play("click"); }
		} else if (target instanceof HTMLInputElement && target.matches('[role="combobox"]')) {
			// Space types into a search box, but opens a picker that has no search.
			if (target.getAttribute("aria-expanded") === "true") {
				if (key === "Enter" && hasActiveChoice(target)) { void play("click"); }
			} else if (["Enter", "ArrowDown", "ArrowUp"].includes(key) || (key === " " && target.readOnly)) {
				playOnOpen(target);
			}
		} else if (key === "Enter" && target.matches('[role="menuitem"]')) {
			void play("click");
		}
	}

	function onInputCapture(event: FormEvent) {
		if (event.isTrusted && event.target instanceof HTMLSelectElement) { void play("click"); }
		if (isTyping(event)) { void play("key"); }
	}

	let hint = "Typing, button and dropdown sounds in this browser";
	if (!supported) { hint = "Audio is unavailable in this browser"; }
	if (failed) { hint = "Audio could not start. Turn Sounds off and back on to try again."; }
	const toggle = <Tooltip title={hint} trigger={["hover", "focus"]}>
		<label className="cr-sounds">
			<span>Sounds</span>
			<Switch id="cr-sounds" aria-label="Dashboard sounds" aria-description={hint}
				checked={enabled && supported} onChange={change} disabled={!supported}
				checkedChildren={failed ? <WarningOutlined /> : <SoundOutlined />}
				unCheckedChildren={<MutedOutlined />} />
		</label>
	</Tooltip>;
	const handlers = {onClickCapture, onMouseDownCapture, onKeyDownCapture, onInputCapture};
	return {toggle, handlers: enabled && supported && !failed ? handlers : {}};
}
