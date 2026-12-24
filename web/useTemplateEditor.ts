import {useLayoutEffect, useRef, useState, type ComponentRef} from "react";
import {Input, message} from "antd";
import {MAX_TEMPLATE_LENGTH} from "../index.js";
import type {TemplateKind} from "../lib/templates.js";
import {
	analyzeTemplate, inlineCode, insertPlaceholder, normalizeBold, styleContent, styleText,
	togglePlaceholder, type ClockMode,
} from "../lib/templateEditor.js";

export function useTemplateEditor(
	value: string, onChange: (next: string) => void, kind?: TemplateKind, plugin = false,
) {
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

	const insert = (word: string, toggle = false) => {
		const field = input.current?.resizableTextArea?.textArea;
		if (!field) { return; }
		const edit = toggle ? togglePlaceholder : insertPlaceholder;
		const {next, caret} = edit(text, word, field.selectionStart, field.selectionEnd, plugin);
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

	function emphasize(mark: "**" | "_" | "`") {
		const field = input.current?.resizableTextArea?.textArea;
		if (!field) { return; }
		const {selectionStart: start, selectionEnd: end} = field;
		if (mark === "`") {
			const styled = inlineCode(text, start, end);
			if (styled) {
				apply(styled.text, styled.caret);
			} else { setHint("Select text on one line without overlapping other backticks."); }
			return;
		}
		if (start === end && (!text || text.includes("{content}"))) {
			apply(styleContent(text || "{content}", mark));
			return;
		}
		// With only event variables, style the whole message unless the admin chose a range.
		const styled = start === end ? styleText(text, mark) : styleText(text, mark, start, end);
		if (styled) {
			apply(styled.text, styled.caret);
		} else {
			setHint("A * or _ in this text would end the style early. Remove it or add \\ before it.");
		}
	}

	return {
		emphasize, ...analysis, input, hint, insert,
		clearHint: () => setHint(""),
		typeText: (next: string) => apply(normalizeBold(next)),
		changeClock: (mode: ClockMode) => apply(clocks.change(mode)),
	};
}
