/**
 * Require --provenance on every npm publish, including indirect invocations.
 *
 * pm-ops audits direct aliases and evaluator calls. Keep the supplemental
 * restrictions on evaluator bindings, publisher arguments and executable
 * expansions that the pinned auditor can accept.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  auditPublishAttestation as canonicalAudit,
  executableShellBodies,
  FOREIGN_PUBLISHERS,
  publishInvocationsIn,
  report,
  trackedPublishSources,
  type PublishAttestationResult,
} from "pm-ops/attestation";
import {
  commandArguments,
  commandCandidates,
  commandName,
  joinContinuations,
  spawnedAsCommand,
  tokenizeCommands,
  type SourceFile,
} from "pm-ops/shell-scan";
import { isMainInvocation } from "./main-invocation.ts";

/** Non-publishing npm verbs; package runner bodies are audited independently. */
const NON_PUBLISH_VERBS = new Set([
  "add", "audit", "ci", "config", "install", "ls", "pack", "pkg", "run", "test", "version", "view",
]);

/** Evaluator names that the supplemental check recognizes in scalar bindings. */
const EVALUATORS = new Set(["eval", "bash", "sh", "dash", "zsh", "ksh"]);

/**
 * Read the independent bodies used by the supplemental check.
 *
 * Workflow metadata stays outside the shell scan. The path passed to pm-ops
 * selects job steps even for workflow-shaped files tracked by shell shebang.
 * Keep checking array-shaped manifest scripts, which pm-ops skips, and the raw
 * shell-looking contents of other executable sources.
 *
 * @param source - Tracked path and source text.
 * @returns Shell bodies for the supplemental checks.
 */
function shellBodies(source: SourceFile): string[] {
  if (/^\.github\/workflows\/.*\.ya?ml$/u.test(source.file)) {
    return executableShellBodies({ ...source, file: ".github/workflows/indirection.yml" })
      .map((body) => body.text);
  }
  if (!/(?:^|\/)package\.json$/u.test(source.file)) return [source.text];

  const scripts: unknown = JSON.parse(source.text)?.scripts;
  if (scripts === null || typeof scripts !== "object") return [];
  return Object.values(scripts as Record<string, unknown>).map((body) => {
    if (typeof body !== "string") throw new Error("non-string package script");
    return body;
  });
}

/**
 * Audit resolved publishes and reject indirection the pinned auditor omits.
 *
 * Preserve the local refusals for raw shell bodies, ambiguous executable words
 * and arguments the canonical scanner leaves unresolved. pm-ops also audits
 * raw bodies. The binding check covers routed evaluators after shell prefixes.
 *
 * @param sources - Tracked executable sources, with repository-relative paths.
 * @returns Canonical recognition and notes plus any indirection failures.
 */
export function auditPublishAttestation(sources: SourceFile[]): PublishAttestationResult {
  const result = canonicalAudit(sources);
  const failures = [...result.failures];
  for (const source of sources) {
    const reasons = new Set<string>();
    try {
      for (const invocation of publishInvocationsIn(source)) {
        if (spawnedAsCommand(invocation.command)
            || commandArguments(invocation.command).some((token) => token.unresolved)) {
          reasons.add("unresolved publish arguments may change provenance");
        }
      }
      for (const body of shellBodies(source)) {
        const isolated = { file: "scripts/indirection-body.sh", text: body };
        const bodyAudit = canonicalAudit([isolated]);
        if (bodyAudit.recognition.kind === "recognized" && bodyAudit.failures.length > 0
            && !result.failures.some((failure) => failure.startsWith(`${source.file}:`))) {
          reasons.add("an independent shell body cannot prove every publish attested");
        }
        for (const invocation of publishInvocationsIn(isolated)) {
          if (spawnedAsCommand(invocation.command)
              || commandArguments(invocation.command).some((token) => token.unresolved)) {
            reasons.add("unresolved publish arguments may change provenance");
          }
        }
        const commands = tokenizeCommands(joinContinuations(body));
        const opaqueVariables = new Set<string>();
        for (const command of commands) {
          // In an assignment-only command, redirections and shell keywords
          // can appear before a binding that the canonical scan skips.
          const assignmentOnly = commandName(command) === undefined;
          for (const token of command) {
            const binding = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/su.exec(token.value);
            if (binding === null || token.startsQuoted) {
              if (assignmentOnly) continue;
              break;
            }
            if (tokenizeCommands(binding[2]).some((bound) => {
              const name = commandName(bound);
              return name === "alias" || (name !== undefined && EVALUATORS.has(name));
            })) opaqueVariables.add(binding[1]);
          }
        }
        for (const command of commands) {
          for (const candidate of commandCandidates(command)) {
            const program = commandName(candidate);
            const args = commandArguments(candidate);
            const primary = program === commandName(command);
            const publisher = program === "npm" || (program !== undefined && FOREIGN_PUBLISHERS.has(program));
            if ((publisher || (primary && (program?.startsWith("$") || program === "")))
                && (spawnedAsCommand(command) || spawnedAsCommand(candidate))) {
              reasons.add("spawned publisher arguments from input cannot be proved");
            }
            if (primary && program?.startsWith("$")) {
              const reference = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/u.exec(program);
              if (reference === null) {
                reasons.add("compound executable expansion cannot be proved");
              }
              if (reference !== null && opaqueVariables.has(reference[1])) {
                reasons.add("variable-routed alias or evaluator cannot be proved");
              }
              if (args.some((token) => token.unresolved)) {
                reasons.add("variable-routed publisher arguments cannot be proved");
              }
            }
            if (primary && (program?.startsWith("$") || program === "")
                && candidate.some((token) => commandName([token]) === program && token.quoted && token.unresolved)) {
              reasons.add("quoted executable expansion has unproven word boundaries");
            }
            if (primary && program !== undefined && !program.startsWith("$") && !program.includes("\n")
                && candidate.some((token) => commandName([token]) === program && token.unresolved)) {
              reasons.add("partially expanded executable cannot be proved");
            }
            if (publisher && args.some((token) => token.unresolved && /\[[ @*]*\]/u.test(token.value))) {
              reasons.add("array expansion in a publisher path cannot be proved");
            }
            if (publisher
                && args.some((token) => token.unresolved)
                && !NON_PUBLISH_VERBS.has(args[0].value)) {
              // Resolved ordinary publishes are checked above. A raw publisher
              // with a literal publish verb has a canonical invocation; one with
              // unknown subcommand/forwarded arguments can disappear entirely.
              if (!args.some((token) => token.value === "publish")) {
                reasons.add("publisher subcommand or function arguments cannot be proved");
              }
            }
          }
        }
      }
    } catch {
      reasons.add("executable source cannot be parsed for indirection");
    }
    for (const reason of reasons) failures.push(`${source.file}: ${reason}; refusing an unresolvable publish-like invocation`);
  }
  return { ...result, failures, notes: failures.length > 0 ? [] : result.notes };
}

/**
 * Apply both checks to every executable source discovered by the canonical gate.
 *
 * @param root - Repository root to verify.
 * @returns Audit result, retaining the canonical non-vacuity check.
 */
export function verify(root: string): PublishAttestationResult {
  return auditPublishAttestation(trackedPublishSources(root).map((file) => ({
    file,
    text: readFileSync(resolve(root, file), "utf8"),
  })));
}

/**
 * Run the gate only when this module is the process entry point.
 *
 * @param argv - Process arguments used to locate the entry point.
 * @param moduleUrl - This module's URL.
 * @param root - Repository root to verify.
 * @returns Whether the verifier ran.
 */
export function runIfMain(argv: string[], moduleUrl: string, root: string): boolean {
  if (!isMainInvocation(argv, moduleUrl)) return false;
  report(verify(root), (line) => process.stdout.write(`${line}\n`), (code) => { process.exitCode = code; });
  return true;
}

runIfMain(process.argv, import.meta.url, resolve(import.meta.dirname, ".."));
