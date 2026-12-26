/**
 * Lint gate: a thin launcher over the canonical fleet ESLint policy in `pm-ops/eslint`.
 */
import { runLintGate } from "pm-ops/eslint";

// The browser app and the legal texts are served as HTML pages. The policy refuses any other authored HTML.
process.exitCode = await runLintGate({ ignores: ["public/*.html"] });
