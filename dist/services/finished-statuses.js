/** Which statuses end the work on an item: a project can register ones of its own beside `closed` and `canceled`. */
import { normalizeStatusInput, readSettingsWithMetadata, resolveRuntimeStatusRegistry } from "@unbrained/pm-cli/sdk";
import { assertObservationalInventoryWarnings, assertPhysicalProjectStorage, getProjectDir, runSerialized } from "./pm-runner.js";
/** The finished statuses of a project, in the order of its settings. */
export function finishedStatuses(settings) {
    return [...resolveRuntimeStatusRegistry(settings.schema).terminal_statuses];
}
/** Build the test for the settings of a project. */
export function finishedIn(settings) {
    const registry = resolveRuntimeStatusRegistry(settings.schema);
    return (status) => registry.terminal_statuses.has(normalizeStatusInput(status ?? "", registry) ?? "");
}
/** Read the settings of a stored project and build its test. */
export function readFinished(userId, slug) {
    return runSerialized(getProjectDir(userId, slug), async (storage) => {
        await assertPhysicalProjectStorage(storage);
        // For settings that it cannot read, pm answers with its defaults and a warning. Those would call finished work open.
        const { settings, warnings } = await readSettingsWithMetadata(storage.tracker);
        assertObservationalInventoryWarnings(warnings);
        return finishedIn(settings);
    });
}
//# sourceMappingURL=finished-statuses.js.map