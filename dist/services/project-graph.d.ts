import { type Graph } from "pm-graph";
import { type PinnedProjectStorage } from "./pm-runner.ts";
/** The complete pm-graph export with an additive web provenance indicator. */
export type ProjectGraph = Graph & {
    source: "pm-graph" | "pm-web";
};
/** Adapt the pinned directory SDK to the graph package's certified-read capability without activating project code. */
export declare function readPinnedProjectGraph(storage: PinnedProjectStorage): Promise<{
    graph: {
        generatedAt: string;
        workspace: string;
        projectKey: string;
        nodes: import("pm-graph").GraphNode[];
        relationships: import("pm-graph").GraphRelationship[];
        source: "pm-graph" | "pm-web";
    };
    extensionAvailable: boolean;
}>;
/** Internal graph sync uses the same SDK projection with a physical pin and no browser grant. */
export declare function readProjectGraph(ownerUserId: string, slug: string): Promise<{
    graph: {
        generatedAt: string;
        workspace: string;
        projectKey: string;
        nodes: import("pm-graph").GraphNode[];
        relationships: import("pm-graph").GraphRelationship[];
        source: "pm-graph" | "pm-web";
    };
    extensionAvailable: boolean;
}>;
