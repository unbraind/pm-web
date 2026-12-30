/** Check the coverage classification of each file in scripts/. */
import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Coverage classifications for files outside the measured source set. */
export interface ScriptClassifications {
  readonly manualScripts?: Readonly<Record<string, string>>;
  readonly generatedScripts?: Readonly<Record<string, string>>;
  readonly pendingScripts?: Readonly<Record<string, string>>;
}

/** Refuse unknown files, stale entries and overlapping classifications. */
export function checkScriptInventory(root: string, required: readonly string[], config: ScriptClassifications): void {
  const scripts = readdirSync(join(root, "scripts"), { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
  const onDisk = new Set(scripts);
  const classified = new Set(required.filter((file) => file.startsWith("scripts/")));
  for (const entries of [config.manualScripts ?? {}, config.generatedScripts ?? {}, config.pendingScripts ?? {}]) {
    for (const [file, reason] of Object.entries(entries)) {
      if (!onDisk.has(file)) throw new Error(`Missing classified script: ${file}`);
      if (classified.has(file)) throw new Error(`Multiple classifications: ${file}`);
      if (typeof reason !== "string" || !reason.trim()) throw new Error(`Script needs a reason: ${file}`);
      classified.add(file);
    }
  }
  for (const file of scripts) {
    if (!classified.has(file)) throw new Error(`Unclassified script: ${file}`);
  }
}
