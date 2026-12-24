import {useEffect, useRef, useState} from "react";

const STEP = 100;

/**
 * The first rows of a long list, and a button that adds more. It presses itself once it scrolls into view.
 * A mod pack can have thousands of rows, and building all of them makes every click and letter slow.
 * `key` says what is listed. Another list starts at its first rows again.
 */
export function useGrowingList<T>(rows: readonly T[], key: string) {
	const [grown, setGrown] = useState({key, count: STEP});
	const count = grown.key === key ? grown.count : STEP;
	const button = useRef<HTMLButtonElement>(null);
	const left = rows.length - count;
	useEffect(() => {
		if (!button.current) { return undefined; }
		const observer = new IntersectionObserver(entries => {
			if (entries.some(entry => entry.isIntersecting)) { setGrown({key, count: count + STEP}); }
		});
		observer.observe(button.current);
		return () => observer.disconnect();
	}, [key, count, left > 0]);
	const more = left > 0 && <button ref={button} className="ir-more"
		onClick={() => setGrown({key, count: count + STEP})}>Show more ({left.toLocaleString()})</button>;
	return {shown: rows.slice(0, count), more};
}
