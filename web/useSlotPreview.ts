import {useLayoutEffect} from "react";

/** Only the visible editor contributes a draft to the destination's capacity meter. */
export function useSlotPreview(onChange: (delta: number) => void, delta: number) {
	useLayoutEffect(() => {
		onChange(delta);
		return () => onChange(0);
	}, [delta, onChange]);
}
