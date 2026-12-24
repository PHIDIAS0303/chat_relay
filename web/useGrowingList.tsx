import {useEffect, useState} from "react";

const STEP = 100;

/**
 * The first rows of a long list, and a button that adds more. It presses itself shortly before it scrolls into view.
 * A mod pack can have thousands of rows, and building all of them makes every click and letter slow.
 * `key` says what is listed. Whenever it changes, the list starts at its first rows again.
 */
export function useGrowingList<T>(rows: readonly T[], key: string) {
	const [count, setCount] = useState(STEP);
	const [listed, setListed] = useState(key);
	if (listed !== key) { setListed(key); setCount(STEP); }
	// Not a ref, because the list can hide and come back with another button.
	const [button, setButton] = useState<HTMLButtonElement | null>(null);
	useEffect(() => {
		if (!button) { return undefined; }
		const observer = new IntersectionObserver(entries => {
			if (entries.some(entry => entry.isIntersecting)) { setCount(count + STEP); }
			// Early enough that the Tab key finds the next row and not the button.
		}, {root: button.parentElement, rootMargin: "400px 0px"});
		observer.observe(button);
		return () => observer.disconnect();
	}, [button, count, key]);
	const left = rows.length - count;
	const more = left > 0 && <button ref={setButton} className="ir-more"
		onClick={() => setCount(count + STEP)}>Show more ({left.toLocaleString()} left)</button>;
	return {shown: rows.slice(0, count), more};
}
