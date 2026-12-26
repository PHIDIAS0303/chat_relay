import {createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode} from "react";
import {ControlContext} from "@clusterio/web_ui";
import {PictureOutlined} from "@ant-design/icons";
import {IconThumbnailsRequest, THUMBNAIL_BATCH} from "../index.js";
import {GRAPHICS_REVISION, type IconReport, type ReportRow} from "../lib/iconReport.js";

type Ref = IconThumbnailsRequest["selection"][number];
type Observe = (element: Element, ref: Ref, show: (png: string) => void) => () => void;
export const ThumbnailContext = createContext<Observe | undefined>(undefined);

// One observer and cache per inventory. Fetch only visible icons, including the actual quality composite.
function observeThumbnails(fetch: (refs: Ref[]) => Promise<(string | null)[]>): Observe {
	const visible = new WeakMap<Element, () => void>();
	const cache = new Map<string, Promise<string | null>>();
	const queue: {ref: Ref; resolve: (png: string | null) => void}[] = [];
	const observer = new IntersectionObserver(entries => {
		for (const {isIntersecting, target} of entries) {
			if (!isIntersecting) { continue; }
			observer.unobserve(target);
			visible.get(target)?.();
		}
		while (queue.length) {
			const batch = queue.splice(0, THUMBNAIL_BATCH);
			void fetch(batch.map(item => item.ref)).then(images => {
				batch.forEach(({resolve}, i) => resolve(images[i]));
			});
		}
	});
	return (element, ref, show) => {
		let active = true;
		visible.set(element, () => {
			const key = JSON.stringify(ref);
			let image = cache.get(key);
			if (!image) {
				image = new Promise(resolve => queue.push({ref, resolve}));
				cache.set(key, image);
			}
			void image.then(png => { if (active && png) { show(png); } });
		});
		observer.observe(element);
		return () => {
			active = false;
			observer.unobserve(element);
			visible.delete(element);
		};
	};
}

export function GraphicsThumbnails({report, children}: {report: IconReport; children: ReactNode}) {
	const control = useContext(ControlContext);
	const [failed, setFailed] = useState(false);
	const [retry, setRetry] = useState(0);
	const [lastReport, setLastReport] = useState(report);
	if (report !== lastReport) {
		setLastReport(report);
		if (failed) {
			setFailed(false);
			setRetry(retry + 1);
		}
	}
	const {revision, packId} = report;
	const observe = useMemo(() => {
		if (packId === null || !revision || !GRAPHICS_REVISION.test(revision)) { return undefined; }
		return observeThumbnails(async refs => {
			try {
				const images = await control.send(new IconThumbnailsRequest({packId}, revision, refs, 64));
				if (images.some(image => !image)) { setFailed(true); }
				return images;
			} catch {
				setFailed(true);
				return refs.map(() => null);
			}
		});
	}, [control, packId, revision, retry]);
	return <ThumbnailContext.Provider value={observe}>
		{failed && <p role="alert">Couldn’t load some icons. Refresh to check the latest catalog.</p>}
		{children}
	</ThumbnailContext.Provider>;
}

export function IconPlaceholder() {
	return <span className="ir-placeholder" aria-hidden><PictureOutlined /></span>;
}

export function Sprite({row}: {row: ReportRow}) {
	const observe = useContext(ThumbnailContext);
	if (observe && row.state !== "unused" && row.state !== "unavailable") {
		return <GraphicsSprite row={row} observe={observe} />;
	}
	return <IconPlaceholder />;
}

export function GraphicsSprite({row, observe}: {row: ReportRow; observe: Observe}) {
	const element = useRef<HTMLSpanElement>(null);
	const [image, show] = useState("");
	const {category, id, quality} = row;
	useEffect(() => {
		if (element.current) { return observe(element.current, {category, id, quality}, show); }
	}, [observe, category, id, quality]);
	return <span ref={element} aria-hidden className="ir-sprite">
		{image ? <img src={`data:image/png;base64,${image}`} alt="" width={32} height={32}
			onError={() => show("")} /> : <IconPlaceholder />}
	</span>;
}
