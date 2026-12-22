// Both the snapshot reader and pixel validation must be optional at controller startup.
async function load() {
	try {
		return {assetLibrary: await import("@solarcloud7/clusterio-asset-library"), loadFailed: false};
	} catch (error) {
		// Omitted optional packages are normal. Report a broken installation once, at startup.
		const missing = error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND"
			&& error.message.includes("'@solarcloud7/clusterio-asset-library'");
		return {assetLibrary: undefined, loadFailed: !missing};
	}
}

export const {assetLibrary, loadFailed} = await load();
