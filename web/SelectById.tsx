import {useEffect, useState, useSyncExternalStore} from "react";
import {Spin} from "antd";
import {searchDiscord} from "../lib/places.js";
import {useLookups} from "./DiscordLookupContext.js";
import type {Lookup, LookupCache} from "../lib/lookups.js";

/** The entry of one value, asked about when nobody has yet. Null is no value to ask about. */
export function useLookup<T>(cache: LookupCache<T>, key: string | null): Lookup<T> | undefined {
	const version = useSyncExternalStore(cache.subscribe, cache.getVersion);

	// Also after the cache was cleared: the value is still shown, so it is asked about again.
	useEffect(() => {
		if (key !== null) { cache.request(key); }
	}, [cache, key, version]);

	return key === null ? undefined : cache.get(key);
}

/** Keep the hover-only clear affordance usable without a pointer or deleting search text. */
export function clearOnDelete(clear: () => void) {
	return (event: React.KeyboardEvent<HTMLInputElement>) => {
		const input = event.currentTarget;
		if (event.key === "Delete" && !event.repeat && !input.value
			&& input.getAttribute("aria-expanded") === "false") {
			event.preventDefault();
			clear();
		}
	};
}

/** Share the same lookup cache as routing and saving. Results only apply to the current search text. */
export function useDiscordSearch(entries: readonly {id: string}[]) {
	const {channels} = useLookups();
	const [input, setInput] = useState("");
	const candidate = searchDiscord(input, entries);
	const check = useLookup(channels, candidate.kind === "checking" ? candidate.id : null);
	const match = searchDiscord(input, entries, check);
	const searchProps = {
		className: "cr-place-select",
		popupMatchSelectWidth: 240,
		showSearch: true,
		searchValue: input,
		onSearch: setInput,
		onDropdownVisibleChange: (open: boolean) => { if (!open) { setInput(""); } },
		filterOption: (_: string, option?: {value?: unknown, name?: string}) => {
			if (match.kind === "checking") { return false; }
			if (match.kind === "name") { return (option?.name ?? "").toLowerCase().includes(match.query); }
			return option?.value === match.id;
		},
		notFoundContent: match.kind === "checking" ? <Spin size="small" /> : "No matching name or accessible ID",
	};
	return {searchProps, match};
}
