import {useContext, useEffect, useId, useState, type ReactNode} from "react";
import {ArrowUpOutlined} from "@ant-design/icons";
import {ControlContext, useDefaultModPack, useModPacks} from "@clusterio/web_ui";
import {ImageExportRequest, type ImageExport} from "../index.js";

// The controller chooses a published catalog. The browser only tracks pack changes.
export function useImageExport(enabled: boolean) {
	const control = useContext(ControlContext);
	const [packs] = useModPacks();
	const preferred = useDefaultModPack();
	const versions = JSON.stringify([...packs.values()].map(p => [p.id, p.updatedAtMs, p.isDeleted]));
	const [images, setImages] = useState<ImageExport | null>();
	const [revision, setRevision] = useState(0);
	useEffect(() => {
		if (!enabled) { return; }
		let active = true;
		control.send(new ImageExportRequest()).then(result => {
			if (active) { setImages(result); }
		}).catch(() => {
			if (active) { setImages(null); }
		});
		return () => { active = false; };
	}, [enabled, control, preferred?.id, versions, revision]);
	return {images: enabled ? images : undefined, refreshImages: () => setRevision(n => n + 1)};
}

export const imageGuide =
	"https://github.com/PHIDIAS0303/chat_relay/blob/main/docs/item-icons.md#optional-clusterio-asset-library";

export function ImageStatus({images}: {images?: ImageExport | null}) {
	if (images === undefined) { return null; }
	const complete = images?.research && images.achievements;
	const partial = images?.research || images?.achievements || images?.ironPlateIcon;
	let label = images ? "No catalog images" : "Images unknown";
	let color = "cr-none";
	if (complete) {
		label = "Images available";
		color = "";
	} else if (partial) {
		label = "Some images missing";
		color = "cr-partial";
	}
	const title = !images ? "Couldn’t check images." : <>
		<strong>{images.pack ?? "No default catalog"}</strong>
		{images.ironPlateIcon && <div>Iron plate preview available</div>}
		<div>Live alerts show icons for instances using the default mod pack.</div>
	</>;
	return <GuidePopup className={`cr-connected cr-images ${color}`} title={title}
		link={{href: imageGuide, label: "Asset Library guide"}}><span />{label}</GuidePopup>;
}

export function GuidePopup({children, className, name, title, link}: {
	children: ReactNode, className: string, name?: string, title: ReactNode, link?: {href: string, label: string},
}) {
	const [open, setOpen] = useState(false);
	const hint = useId();
	return <div className="cr-image-status" onMouseEnter={() => setOpen(true)}
		onMouseLeave={event => { if (!event.currentTarget.contains(document.activeElement)) { setOpen(false); } }}
		onFocus={() => setOpen(true)}
		onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) { setOpen(false); } }}
		onKeyDown={event => {
			if (event.key === "Escape") {
				event.currentTarget.querySelector("button")?.focus();
				setOpen(false);
			}
		}}>
		<button type="button" className={className} aria-label={name} aria-expanded={open}
			aria-describedby={open ? hint : undefined} onClick={() => setOpen(true)}>{children}</button>
		{open && <div className="cr-image-popup">
			<div role="tooltip" id={hint}>{title}</div>
			{link && <a className="cr-image-guide" target="_blank" rel="noopener noreferrer" href={link.href}>
				{link.label} <ArrowUpOutlined rotate={45} aria-hidden />
			</a>}
		</div>}
	</div>;
}
