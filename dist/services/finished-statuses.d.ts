/** Which statuses end the work on an item: a project can register ones of its own beside `closed` and `canceled`. */
import { type PmSettings } from "@unbrained/pm-cli/sdk";
/** Tells whether a status ends the work on an item. Other spellings that pm accepts, such as `cancelled`, count too. */
export type IsFinished = (status: string | undefined) => boolean;
/** The finished statuses of a project, in the order of its settings. */
export declare function finishedStatuses(settings: PmSettings): string[];
/** Build the test for the settings of a project. */
export declare function finishedIn(settings: PmSettings): IsFinished;
/** Read the settings of a stored project and build its test. */
export declare function readFinished(userId: string, slug: string): Promise<IsFinished>;
