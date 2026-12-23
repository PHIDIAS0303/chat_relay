import {useLayoutEffect, useRef, useState, type ComponentRef} from "react";
import {Input, message} from "antd";
import {DEFAULT_TEMPLATE, MAX_TEMPLATE_LENGTH} from "../index.js";
import type {TemplateKind} from "../lib/templates.js";
import {analyzeTemplate, insertPlaceholder, normalizeBold, type ClockMode} from "../lib/templateEditor.js";

export function useTemplateEditor(value: string, onChange: (next: string) => void, kind?: TemplateKind) {
	const analysis = analyzeTemplate(value, kind);
	const {text, clocks} = analysis;
	const input = useRef<ComponentRef<typeof Input.TextArea>>(null);
	const pendingCaret = useRef<number | null>(null);
	const [hint, setHint] = useState("");
	// React may replace the selection while committing a controlled textarea value.
	useLayoutEffect(() => {
		// Reset and discard can replace the draft without passing through apply().
		setHint("");
		const caret = pendingCaret.current;
		if (caret === null) { return; }
		pendingCaret.current = null;
		input.current?.resizableTextArea?.textArea.setSelectionRange(caret, caret);
	}, [text]);

	const apply = (next: string, caret?: number) => {
		if (next.length > MAX_TEMPLATE_LENGTH) {
			setHint(`That edit would exceed the ${MAX_TEMPLATE_LENGTH}-character limit.`);
			return;
		}
		setHint("");
		if (caret !== undefined) {
			input.current?.focus();
			pendingCaret.current = caret;
		}
		onChange(next);
	};

	const insert = (word: string) => {
		const field = input.current?.resizableTextArea?.textArea;
		if (!field) { return; }
		const {next, caret} = insertPlaceholder(text, word, field.selectionStart, field.selectionEnd);
		if (next !== text) {
			apply(next, caret);
			return;
		}
		field.focus();
		field.setSelectionRange(caret, caret);
		if (analysis.fields.includes(word)) {
			message.info({content: `${word} is already in the template.`, key: "cr-field-present"});
		}
	};

	return {
		...analysis, input, hint, insert,
		clearHint: () => setHint(""),
		typeText: (next: string) => apply(normalizeBold(next)),
		changeClock: (mode: ClockMode) => apply(clocks.change(mode)),
		reset: () => apply(DEFAULT_TEMPLATE),
	};
}
