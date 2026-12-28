import { configureWatcherHealth, recordSweep } from "./realtime-observability.ts";
import { logError } from "../observability.ts";
import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { resolveProjectDir } from "./pm-runner.ts";
import {
  consumeSignaledMutation,
  deliverProjectEvent,
  getActiveProjectIds,
  wasSignaledWithin,
  type SSEEvent,
} from "./sse.ts";
import { cachedProjectDir, dropInactive, positiveIntEnv } from "./watcher-utils.ts";

// Safety-net filesystem sweep. The mutation-event stream
// (src/services/mutation-event-watcher.ts) is now the PRIMARY out-of-band change
// detector; this poll only catches raw non-pm writes that bypass the committed
// history (git merge, rsync restore, manual edits). Slower default cadence keeps
// per-tick stat I/O low since the primary path covers committed mutations at
// ~250ms latency.
const DEFAULT_INTERVAL_MS = 15_000;
const MIN_INTERVAL_MS = 500;
// Item-type directories that hold user-facing `.toon` items:
const ITEM_DIRS = [
  "tasks", "issues", "epics", "features", "chores",
  "decisions", "meetings", "milestones", "reminders", "events",
];
// Default cap on `stat` calls per project per tick. Projects with more eligible
// files are swept round-robin across ticks so I/O stays bounded (see
// stepWorkspaceSweep); overridable via PM_WATCH_MAX_FILES_PER_TICK.
const DEFAULT_MAX_FILES_PER_TICK = 8_000;

// FNV-1a (32-bit), computed over UTF-8 bytes via `Math.imul` — fast, no BigInt
// per byte and no allocation. Used to bind each file's path to its mtime so the
// aggregate fingerprint below can't be aliased by rearranging raw mtimes.
/**
 * Compute a 32-bit FNV-1a hash of a string.
 *
 * Folds each character code (via `charCodeAt`) into the running hash with the
 * FNV prime `0x01000193` using `Math.imul`, and returns the unsigned 32-bit
 * result (`>>> 0`). Used to bind a file path to its mtime so the aggregate
 * workspace fingerprint resists aliasing by rearranging raw mtimes, though the
 * 32-bit hash cannot guarantee collision freedom.
 *
 * @param str - The string to hash.
 * @returns The unsigned 32-bit FNV-1a hash.
 */
function fnv1a32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// A file's fingerprint contribution — its path bound to its mtime. Combined
// order-independently via XOR *and* sum so rearranging mtimes across paths still
// changes the aggregate (defeats the count:max:sum aliasing described below).
function fileFingerprint(subdir: string, name: string, mtimeMs: number): number {
  return fnv1a32(`${subdir}/${name}:${Math.round(mtimeMs)}`);
}

// Enumerate every eligible `.toon`/`.jsonl` item file in a stable, deterministic
// order (ITEM_DIRS order, then history; names sorted within each dir). This is
// cheap regardless of project size: one `readdir` syscall per subdir, names
// only — it performs NO `stat` calls. The expensive per-file `stat` work is what
// the round-robin sweep below bounds per tick.
/**
 * List every eligible item file under a pm workspace, deterministically.
 *
 * Reads each item-type directory in {@link ITEM_DIRS} for `.toon` files and
 * the `history` directory for `.jsonl` files, names sorted within each, and
 * returns them in that fixed order. Performs only `readdir` calls (no `stat`),
 * so it is cheap regardless of project size; directories that do not exist are
 * silently skipped.
 *
 * @param pmDir - The `.agents/pm` directory of a project.
 * @returns The eligible files as `{ subdir, name }` pairs.
 */
async function enumerateEligibleFiles(pmDir: string): Promise<Array<{ subdir: string; name: string }>> {
  const files: Array<{ subdir: string; name: string }> = [];
  const collect = async (subdir: string, ext: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(path.join(pmDir, subdir), { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return; // absent item-type directories are normal
    }
    const names = entries
      .filter((e) => e.isFile() && e.name.endsWith(ext))
      .map((e) => e.name)
      .sort();
    for (const name of names) files.push({ subdir, name });
  };
  for (const d of ITEM_DIRS) await collect(d, ".toon");
  await collect("history", ".jsonl");
  return files;
}

/**
 * Compute a one-shot change-detection signature for a whole workspace.
 *
 * Enumerates every eligible file, `stat`s each one, and folds a per-file
 * fingerprint (path bound to mtime) into a `count`, an XOR accumulator, and a
 * sum (wrapping mod 2^32) so distinct file/mtime arrangements are unlikely to
 * share the same `count:xor:sum` string (though the 32-bit fingerprint cannot
 * guarantee collision freedom). Files that vanish between `readdir` and
 * `stat` are ignored. This stats every file in one pass; the live watcher uses
 * the bounded {@link stepWorkspaceSweep} variant instead.
 *
 * @param dir - A project root (`<PROJECTS_ROOT>/<userId>/<slug>`).
 * @returns The workspace signature string.
 */
export async function computeWorkspaceSignature(dir: string): Promise<string> {
  // dir is a project root: <PROJECTS_ROOT>/<userId>/<slug>.
  // Detect out-of-band changes without recursive inotify or per-file memory.
  // A reduced max(mtime) alone misses (1) mtime-preserving restores (older
  // mtimes never advance the max) and (2) same-instant add/remove; a raw
  // count:max:sum(mtime) additionally *aliases* distinct states ({100,200,300}
  // and {150,150,300} share count/max/sum). So fingerprint each file by a hash
  // of its path bound to its mtime and combine order-independently via XOR *and*
  // sum. One-shot: stats every eligible file. `stepWorkspaceSweep` is the
  // bounded, tick-spread variant used by the live watcher.
  const pmDir = path.join(dir, ".agents", "pm");
  const files = await enumerateEligibleFiles(pmDir);
  let count = 0;
  let xorAcc = 0;
  let sumAcc = 0;
  for (const f of files) {
    try {
      const s = await stat(path.join(pmDir, f.subdir, f.name));
      const h = fileFingerprint(f.subdir, f.name, s.mtimeMs);
      count += 1;
      xorAcc ^= h;
      sumAcc = (sumAcc + h) >>> 0; // wraps mod 2^32 — order-independent
    } catch {
    // file vanished between readdir and stat — ignore
    }
  }
  return `${count}:${xorAcc >>> 0}:${sumAcc}`;
}

// In-progress sweep accumulators + cursor for one project. A "sweep" folds every
// eligible file's fingerprint into (count, xor, sum) across as many ticks as it
// takes, statting at most `maxFilesPerTick` files per tick. Only when the sweep
// completes does the watcher produce a full-workspace signature comparable to
// the previous sweep's — so detection latency for a >cap project is bounded by
// ceil(totalFiles / maxFilesPerTick) ticks while per-tick stat I/O stays capped.
/**
 * Accumulators and cursor for one project's round-robin filesystem sweep.
 *
 * A sweep folds every eligible file's fingerprint into `count`/`xor`/`sum` over
 * as many ticks as needed, statting at most `maxFilesPerTick` files per tick.
 * `cursor` is the index into the eligible-file list reached so far; a complete
 * sweep produces a `count:xor:sum` signature comparable to the previous one.
 */
export interface WorkspaceSweepState {
  cursor: number;
  count: number;
  xor: number;
  sum: number;
}

/** A sweep that has looked at no file yet; the cycle starts every new sweep from one of these. */
export function newSweepState(): WorkspaceSweepState {
  return { cursor: 0, count: 0, xor: 0, sum: 0 };
}

/**
 * Reads at most `maxFilesPerTick` more files of the tracker's listing and folds each path and mtime into the running totals.
 * A file that vanished between listing and stat is skipped; the signature exists only once the cursor reaches the end.
 */
export async function stepWorkspaceSweep(
  dir: string,
  state: WorkspaceSweepState,
  maxFilesPerTick: number,
): Promise<{ completed: boolean; signature?: string; filesScanned: number }> {
  const pmDir = path.join(dir, ".agents", "pm");
  const files = await enumerateEligibleFiles(pmDir);
  const total = files.length;
  const initialCursor = state.cursor;
  const end = Math.min(state.cursor + maxFilesPerTick, total);
  for (let i = state.cursor; i < end; i += 1) {
    const f = files[i];
    try {
      const s = await stat(path.join(pmDir, f.subdir, f.name));
      const h = fileFingerprint(f.subdir, f.name, s.mtimeMs);
      state.count += 1;
      state.xor ^= h;
      state.sum = (state.sum + h) >>> 0;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  state.cursor = end;
  // Sweep completes once the cursor reaches the current file count (also when a
  // shrink moved `total` at or below the cursor). Small projects (<= cap files)
  // finish in a single tick — identical to the one-shot signature, no latency.
  if (state.cursor >= total) {
    return { filesScanned: Math.max(0, end - initialCursor), completed: true, signature: `${state.count}:${state.xor >>> 0}:${state.sum}` };
  }
  return { filesScanned: Math.max(0, end - initialCursor), completed: false };
}

/**
 * The knobs and seams of one watch cycle. Every function may be replaced, so a test drives the cycle without timers; the
 * first observation of a project only records its signature and never emits.
 */
export interface ProjectWatcherDeps {
  intervalMs?: number;
  suppressWindowMs?: number;
  // Max `stat` calls per project per tick. A project with more eligible files is
  // swept round-robin across ticks (bounded I/O; every file eventually covered).
  maxFilesPerTick?: number;
  getActiveProjectIds?: () => string[];
  resolveProjectDir?: (projectId: string) => Promise<string | null>;
  // One-shot full-workspace signature. When provided, it overrides the default
  // bounded sweep and is treated as a sweep that completes every tick (used by
  // tests and any caller that already has O(1) signature semantics).
  readSignature?: (projectDir: string) => Promise<string>;
  // Advance one bounded window of a multi-tick sweep. Defaults to
  // `stepWorkspaceSweep`; ignored when `readSignature` is supplied.
  stepSignature?: (
    projectDir: string,
    state: WorkspaceSweepState,
    maxFilesPerTick: number,
  ) => Promise<{ completed: boolean; signature?: string; filesScanned?: number }>;
  wasSignaledWithin?: (projectId: string, windowMs: number) => boolean;
  consumeSignal?: (projectId: string) => void;
  emit?: (projectId: string, event: SSEEvent) => void;
  onError?: (err: unknown) => void;
}

/** Adapt a one-shot signature reader into a sweep step that always completes. */
function bindLegacySignature(
  readSignature: (projectDir: string) => Promise<string>,
): NonNullable<ProjectWatcherDeps["stepSignature"]> {
  return async function readLegacySignature(dir: string): Promise<{ completed: boolean; signature?: string }> {
    return { completed: true, signature: await readSignature(dir) };
  };
}

/**
 * Pure, testable cycle. Holds each project's last signature and sweep position across ticks; a tick that is already
 * running is not started again. A change seen while a write signal is fresh is counted as that write and emits nothing.
 */
export function createProjectWatchCycle(deps: ProjectWatcherDeps = {}): {
  tick: () => Promise<void>;
  suppressWindowMs: number;
} {
  const intervalMs = Math.max(MIN_INTERVAL_MS, deps.intervalMs ?? positiveIntEnv("PM_WATCH_INTERVAL_MS", DEFAULT_INTERVAL_MS));
  const suppressWindowMs = deps.suppressWindowMs ?? intervalMs * 2 + 3_000;
  const maxFilesPerTick = Math.max(1, deps.maxFilesPerTick ?? DEFAULT_MAX_FILES_PER_TICK);
  const getIds = deps.getActiveProjectIds ?? getActiveProjectIds;
  const resolveDir = deps.resolveProjectDir ?? resolveProjectDir;
  const signaled = deps.wasSignaledWithin ?? wasSignaledWithin;
  const consumeSignal = deps.consumeSignal ?? consumeSignaledMutation;
  const emit = deps.emit ?? deliverProjectEvent;
  const onError = deps.onError ?? (() => undefined);

  // A caller-supplied one-shot `readSignature` is adapted into a sweep that
  // completes on the first tick, so legacy callers/tests keep exact semantics.
  // A named function keeps the return type off an arrow, which the lint parser
  // rejects when a generic annotation follows `=>` in this ternary.
  const legacyReadSig = deps.readSignature;
  const stepSig = legacyReadSig
    ? bindLegacySignature(legacyReadSig)
    : deps.stepSignature ?? stepWorkspaceSweep;

  const lastSeen = new Map<string, string>();
  const dirCache = new Map<string, string | null>();
  const sweeps = new Map<string, WorkspaceSweepState>();
  let inFlight = false;

  const tick = async (): Promise<void> => {
    if (inFlight) return; // never overlap ticks
    inFlight = true;
    const started = performance.now();
    let filesScanned = 0;
    let changes = 0;
    let errors = 0;
    try {
      const ids = getIds();
      const active = new Set(ids);
      dropInactive(lastSeen, active);
      dropInactive(dirCache, active);
      dropInactive(sweeps, active);
      for (const projectId of ids) {
        try {
          const dir = await cachedProjectDir(projectId, dirCache, resolveDir);
          if (!dir) continue;
          let state = sweeps.get(projectId);
          if (!state) { state = newSweepState(); sweeps.set(projectId, state); }
          const result = await stepSig(dir, state, maxFilesPerTick);
          filesScanned += result.filesScanned ?? 0;
          const { completed, signature } = result;
          if (!completed || signature === undefined) continue; // mid-sweep — resume next tick
          sweeps.set(projectId, newSweepState()); // reset for the next sweep
          const sig = signature;
          const prev = lastSeen.get(projectId);
          if (prev === undefined) {
            lastSeen.set(projectId, sig); // baseline — never emit on first observation
            continue;
          }
          if (sig !== prev) {
            changes += 1;
            lastSeen.set(projectId, sig);
            if (signaled(projectId, suppressWindowMs)) {
              // Attribute this one delta to the signaled write and consume the
              // signal, so a *later* unrelated direct edit in the same window is
              // no longer swallowed — it will find no signal and emit.
              consumeSignal(projectId);
            } else {
              emit(projectId, { type: "workspace-changed", data: { source: "filesystem" } });
            }
          }
        } catch (err) {
          sweeps.delete(projectId);
          errors += 1;
          onError(err);
        }
      }
    } catch (err) {
      errors += 1;
      onError(err);
    } finally {
      recordSweep(Math.round(performance.now() - started), filesScanned, changes, errors);
      inFlight = false;
    }
  };

  return { tick, suppressWindowMs };
}

/**
 * Runs the cycle on an interval until the returned function is called. `PM_WATCH_PROJECTS=false` disables the sweep
 * entirely, in which case the function does nothing and returns an empty stop.
 */
export function startProjectWatcher(deps: ProjectWatcherDeps = {}): () => void {
  const enabled = process.env.PM_WATCH_PROJECTS !== "false";
  const intervalMs = Math.max(MIN_INTERVAL_MS, deps.intervalMs ?? positiveIntEnv("PM_WATCH_INTERVAL_MS", DEFAULT_INTERVAL_MS));
  configureWatcherHealth(intervalMs, enabled);
  if (!enabled) return () => undefined;
  const maxFilesPerTick = deps.maxFilesPerTick ?? positiveIntEnv("PM_WATCH_MAX_FILES_PER_TICK", DEFAULT_MAX_FILES_PER_TICK);
  const onError = deps.onError ?? ((err: unknown) => logError("watcher_error", err));
  const { tick } = createProjectWatchCycle({ ...deps, intervalMs, maxFilesPerTick, onError });
  const timer = setInterval(() => { void tick().catch(onError); }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}