/** Which statuses end the work on an item: a project can register ones of its own beside `closed` and `canceled`. */
import { normalizeStatusInput, readSettings, resolveRuntimeStatusRegistry } from "@unbrained/pm-cli/sdk";
import { assertPhysicalProjectStorage, getProjectDir, runSerialized } from "./pm-runner.js";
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
        return finishedIn(await readSettings(storage.tracker));
    });
}
//# sourceMappingURL=finished-statuses.js.map