import {useEffect} from "react";

export type LeaveCommands = React.MutableRefObject<(() => Promise<boolean>) | undefined>;

/** Guard tab switches, same-page links, history traversal and closing the browser tab. */
export function useCommandLeave(leave: LeaveCommands, active: boolean, dirty: boolean, close: () => Promise<boolean>) {
	useEffect(() => {
		if (!active) { return undefined; }
		leave.current = close;
		const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
		// Clusterio's menu handles Enter on the item itself, before its link gets a click.
		const link = (event: MouseEvent | KeyboardEvent) => {
			if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.defaultPrevented) { return; }
			if (event instanceof KeyboardEvent ? event.key !== "Enter" : event.button !== 0) { return; }
			if (!(event.target instanceof Element)) { return; }
			const item = event.target.closest<HTMLElement>('[role="menuitem"]');
			const anchor = event.target.closest("a") ?? item?.querySelector("a");
			if (!anchor || anchor.target || !anchor.href) { return; }
			event.preventDefault();
			event.stopPropagation();
			void close().then(ok => { if (ok) { requestAnimationFrame(() => (item ?? anchor).click()); } });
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
			document.addEventListener("keydown", link, true);
		}
		return () => {
			leave.current = undefined;
			window.navigation?.removeEventListener("navigate", history);
			window.removeEventListener("beforeunload", warn);
			document.removeEventListener("click", link, true);
			document.removeEventListener("keydown", link, true);
		};
	});
}
