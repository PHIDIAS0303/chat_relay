// Control characters, and the ones that reorder or hide text. A joiner stays, because emojis need it.
const HIDDEN = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;

/** Text from elsewhere on a single line, so that it cannot start a line of its own or control a terminal. */
export const oneLine = (text: string) => text.replace(/\s+/g, " ").replace(HIDDEN, "").trim();
