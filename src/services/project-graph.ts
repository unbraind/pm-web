import { discoverExtensions, readSettings } from "@unbrained/pm-cli/sdk";
import { graphFromItems, type Graph, type ProjectionSource } from "pm-graph";
import { assertProjectStorage, getProjectDir, orderCertifiedProjectItems, pinProjectStorage, readObservationalCompleteList, runOnPinnedStorage, type PinnedProjectStorage } from "./pm-runner.ts";

/** The complete pm-graph export with an additive web provenance indicator. */
export type ProjectGraph = Graph & { source: "pm-graph" | "pm-web" };

/** A bound certified read, the callback arm of pm-graph's read-only ProjectionSource.
 * It carries no directory locator or database discriminator into the projection.
 */
type GraphCorpus = Pick<Extract<ProjectionSource, { read: unknown }>, "read">;

/** Build the full single-project export. The cross-workspace projector intentionally drops export fields. */
async function projectGraph(source: GraphCorpus, workspace: string, extensionAvailable: boolean) {
  const corpus = await source.read();
  return {
    graph: {
      ...graphFromItems(corpus.items, workspace, new Map()),
      source: extensionAvailable ? "pm-graph" : "pm-web",
    } satisfies ProjectGraph,
    extensionAvailable,
  };
}

/** Adapt the pinned directory SDK to the graph package's certified-read capability without activating project code. */
export async function readPinnedProjectGraph(storage: PinnedProjectStorage) {
  const { tracker: pmRoot, workspace: cwd } = storage;
  const settings = await readSettings(pmRoot);
  const { effective } = await discoverExtensions({ pmRoot, cwd, settings });
  const extensionAvailable = effective.some(extension => extension.name === "pm-graph" && extension.layer === "project");
  return projectGraph({
    read: async () => orderCertifiedProjectItems(storage, await readObservationalCompleteList(storage)),
  }, cwd, extensionAvailable);
}

/** Internal graph sync uses the same SDK projection with a physical pin and no browser grant. */
export async function readProjectGraph(ownerUserId: string, slug: string) {
  const storage = await pinProjectStorage(getProjectDir(ownerUserId, slug));
  return runOnPinnedStorage(storage, async () => {
    await assertProjectStorage(storage);
    const result = await readPinnedProjectGraph(storage);
    await assertProjectStorage(storage);
    return result;
  });
}
