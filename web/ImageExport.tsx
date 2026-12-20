import {useContext, useEffect, useState} from "react";
import {Tooltip} from "antd";
import {ControlContext, useDefaultModPack, useModPacks} from "@clusterio/web_ui";
import {ImageExportRequest, type ImageExport} from "../index.js";
import {previewPack} from "../lib/iconPack.js";

// Refresh on pack changes and manual rechecks. Counts and sample tiles come from the
// same validated sprite sheet used for Discord, excluding installed fallback images.
export function useImageExport(enabled: boolean) {
	const control = useContext(ControlContext);
	const [packs] = useModPacks();
	const preferred = useDefaultModPack();
	const pack = previewPack(preferred && (packs.get(preferred.id) ?? preferred), packs.values());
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
	}, [enabled, control, pack?.id, pack?.updatedAtMs, revision]);
	return {images: enabled ? images : undefined, refreshImages: () => setRevision(n => n + 1)};
}

export function ImageStatus({images}: {images?: ImageExport | null}) {
	if (images === undefined) { return null; }
	const complete = images?.research && images.achievements;
	const partial = images?.research || images?.achievements || images?.ironPlateIcon;
	let label = images ? "No exported images" : "Images unknown";
	let color = "cr-none";
	if (complete) {
		label = "Images available";
		color = "";
	} else if (partial) {
		label = "Partial image export";
		color = "cr-partial";
	}
	const title = !images ? "Couldn’t check image exports." : <>
		<strong>{images.pack ?? "No exported mod pack"}</strong>
		<div>Research icons · {images.research}</div>
		<div>Achievement icons · {images.achievements}</div>
		{images.ironPlateIcon && <div>Iron plate preview available</div>}
		Live alerts use each instance’s mod pack. Installed artwork is excluded.
	</>;
	return <Tooltip title={title} trigger={["hover", "focus", "click"]}>
		<button type="button" className={`cr-connected cr-images ${color}`}><span />{label}</button>
	</Tooltip>;
}
