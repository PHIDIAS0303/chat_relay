import {useCallback, useEffect, useLayoutEffect, useRef, useState} from "react";

const STEP = 100;

/**
 * The first rows of a long list, and a button that adds more. It presses itself shortly before it scrolls into view.
 * A mod pack can have thousands of rows, and building all of them makes every click and letter slow.
 * Attach rowsRef to the direct parent of the rows. A new key starts the list at its first rows again.
 */
export function useGrowingList<T>(rows: readonly T[], key: string) {
	const [count, setCount] = useState(STEP);
	const [listed, setListed] = useState(key);
	if (listed !== key) { setListed(key); setCount(STEP); }
	// Not a ref, because the list can hide and come back with another button.
	const [button, setButton] = useState<HTMLButtonElement | null>(null);
	const container = useRef<HTMLElement | null>(null);
	const rowsRef = useCallback((parent: HTMLElement | null) => { container.current = parent; }, []);
	const focusFrom = useRef<number>();
	const grow = useCallback((moveFocus: boolean) => {
		if (moveFocus) { focusFrom.current = count; }
		setCount(count + STEP);
	}, [count]);
	useLayoutEffect(() => {
		const index = focusFrom.current;
		focusFrom.current = undefined;
		if (index === undefined || index >= count) { return; }
		const row = container.current?.children[index];
		if (!(row instanceof HTMLElement)) { return; }
		const control = row.querySelector<HTMLElement>("input:enabled, button:enabled");
		// Read-only rows have no controls. Keep them out of the normal tab order.
		if (!control) { row.tabIndex = -1; }
		const target = control ?? row;
		target.focus({preventScroll: true});
		// Default focus scrolling can leave the checkbox behind the sticky selection bar.
		target.scrollIntoView({block: "center", inline: "nearest"});
	}, [count, key]);
	useEffect(() => {
		if (!button) { return undefined; }
		const observer = new IntersectionObserver(entries => {
			if (entries.some(entry => entry.isIntersecting)) { grow(document.activeElement === button); }
			// Early enough that the Tab key finds the next row and not the button.
		}, {root: button.parentElement, rootMargin: "400px 0px"});
		observer.observe(button);
		return () => observer.disconnect();
	}, [button, grow, key]);
	const left = rows.length - count;
	const more = left > 0 && <button ref={setButton} className="ir-more"
		onClick={() => grow(true)}>Show more ({left.toLocaleString()} left)</button>;
	return {shown: rows.slice(0, count), more, rowsRef};
}
