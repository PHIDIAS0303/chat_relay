// Store mode and text together. Plain text always replaces both through a legacy write.
// Encode opening braces in the JSON envelope so an older reader never sees a valid
// placeholder, and a valid legacy full template can never be mistaken for an envelope.
function envelope(key: "body" | "full", text: string) {
	const value = JSON.stringify(text).replaceAll("{", "\\u007b");
	return `{"${key}":${value}}`;
}

function unpack(raw: string) {
	if (!raw.startsWith("{\"body\":") && !raw.startsWith("{\"full\":")) { return null; }
	try {
		const key = raw.startsWith("{\"body\":") ? "body" : "full";
		const text = JSON.parse(raw)[key];
		if (typeof text === "string" && envelope(key, text) === raw) { return {text, wrapped: key === "body"}; }
	} catch { /* Ordinary text can start with a brace. */ }
	return null;
}

export function decodeOverride(raw: string | null) {
	return raw && unpack(raw) || {text: raw ?? "", wrapped: !raw};
}

export function encodeOverride(text: string, wrapped: boolean) {
	if (!text) { return ""; }
	if (wrapped) { return envelope("body", text); }
	return unpack(text) ? envelope("full", text) : text;
}
