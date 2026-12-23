import {useLayoutEffect, useRef, useState, type ComponentRef} from "react";
import {Input, message} from "antd";
import {MAX_TEMPLATE_LENGTH} from "../index.js";
import type {TemplateKind} from "../lib/templates.js";
import {
	analyzeTemplate, insertPlaceholder, normalizeBold, styleContent, styleText, type ClockMode,
} from "../lib/templateEditor.js";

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

	function emphasize(mark: "**" | "_") {
		const field = input.current?.resizableTextArea?.textArea;
		if (!field) { return; }
		const {selectionStart: start, selectionEnd: end} = field;
		if (start === end && (!text || text.includes("{content}"))) {
			apply(styleContent(text || "{content}", mark));
			return;
		}
		// With only event variables, style the whole message unless the admin chose a range.
		const from = start === end ? 0 : start;
		const to = start === end ? text.length : end;
		const joined = /\w/.test(text[from - 1] ?? "") || /\w/.test(text[to] ?? "");
		const styled = styleText(text.slice(from, to), mark, joined);
		apply(text.slice(0, from) + styled + text.slice(to), from + styled.length);
	}

	return {
		emphasize, ...analysis, input, hint, insert,
		clearHint: () => setHint(""),
		typeText: (next: string) => apply(normalizeBold(next)),
		changeClock: (mode: ClockMode) => apply(clocks.change(mode)),
	};
}
