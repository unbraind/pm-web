import { discoverExtensions, readSettings } from "@unbrained/pm-cli/sdk";
import { graphFromItems } from "pm-graph";
import { assertProjectStorage, getProjectDir, orderCertifiedProjectItems, pinProjectStorage, readObservationalCompleteList, runOnPinnedStorage } from "./pm-runner.js";
/** Build the full single-project export. The cross-workspace projector intentionally drops export fields. */
async function projectGraph(source, workspace, extensionAvailable) {
    const corpus = await source.read();
    return {
        graph: {
            ...graphFromItems(corpus.items, workspace, new Map()),
            source: extensionAvailable ? "pm-graph" : "pm-web",
        },
        extensionAvailable,
    };
}
/** Adapt the pinned directory SDK to the graph package's certified-read capability without activating project code. */
export async function readPinnedProjectGraph(storage) {
    const { tracker: pmRoot, workspace: cwd } = storage;
    const settings = await readSettings(pmRoot);
    const { effective } = await discoverExtensions({ pmRoot, cwd, settings });
    const extensionAvailable = effective.some(extension => extension.name === "pm-graph" && extension.layer === "project");
    return projectGraph({
        read: async () => orderCertifiedProjectItems(storage, await readObservationalCompleteList(storage)),
    }, cwd, extensionAvailable);
}
/** Internal graph sync uses the same SDK projection with a physical pin and no browser grant. */
export async function readProjectGraph(ownerUserId, slug) {
    const storage = await pinProjectStorage(getProjectDir(ownerUserId, slug));
    return runOnPinnedStorage(storage, async () => {
        await assertProjectStorage(storage);
        const result = await readPinnedProjectGraph(storage);
        await assertProjectStorage(storage);
        return result;
    });
}
//# sourceMappingURL=project-graph.js.map