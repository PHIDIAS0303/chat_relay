import {useEffect} from "react";

export type LeaveCommands = React.MutableRefObject<(() => Promise<boolean>) | undefined>;

/** Guard tab switches, same-page links, history traversal and closing the browser tab. */
export function useCommandLeave(leave: LeaveCommands, active: boolean, dirty: boolean, close: () => Promise<boolean>) {
	useEffect(() => {
		if (!active) { return undefined; }
		leave.current = close;
		const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
		const link = (event: MouseEvent) => {
			if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button) { return; }
			const anchor = event.target instanceof Element && event.target.closest("a");
			if (!anchor || anchor.target || !anchor.href || event.defaultPrevented) { return; }
			event.preventDefault();
			event.stopPropagation();
			void close().then(ok => { if (ok) { requestAnimationFrame(() => anchor.click()); } });
		};
		const history = (event: NavigateEvent) => {
			if (!event.cancelable || event.navigationType !== "traverse" || !event.destination.sameDocument) { return; }
			event.preventDefault();
			const key = event.destination.key;
			void close().then(ok => {
				if (ok) { requestAnimationFrame(() => window.navigation.traverseTo(key)); }
			});
		};
		if (dirty) {
			window.navigation?.addEventListener("navigate", history);
			window.addEventListener("beforeunload", warn);
			document.addEventListener("click", link, true);
		}
		return () => {
			leave.current = undefined;
			window.navigation?.removeEventListener("navigate", history);
			window.removeEventListener("beforeunload", warn);
			document.removeEventListener("click", link, true);
		};
	});
}
