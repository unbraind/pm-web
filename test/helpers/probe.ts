import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

/** A one-slot runner serializes independent work as well as work on the same tracker. */
export function singleCommandSlot(): boolean {
  return Number.parseInt(process.env.PM_WEB_PM_CONCURRENCY ?? '8', 10) === 1;
}

/** Stop at the named checkpoint if its operation ends early or the observation never arrives. */
export async function waitForProbe<T>(name: string, signal: Promise<T>, operation?: Promise<unknown>, timeoutMs = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${name}`)), timeoutMs);
  });
  try {
    const waits: Promise<T>[] = [signal, timeout];
    if (operation) waits.push(operation.then(() => { throw new Error(`Operation finished before ${name}`); }));
    return await Promise.race(waits);
  } finally { clearTimeout(timer); }
}

/** Run selected tests in a clean one-slot process and surface the failing checkpoint from its TAP output. */
export async function singleSlotTests(file: string, options: string[], timeout: number, fixture: NodeJS.ProcessEnv = {}): Promise<string> {
  const { stdout } = await promisify(execFile)(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', ...options, fileURLToPath(file)], {
    env: { PATH: [path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter), ...fixture,
      PM_WEB_PM_CONCURRENCY: '1', PM_TELEMETRY_DISABLED: '1', PM_SENTRY_DISABLED: '1', PM_AUTHOR: 'single-slot-test' }, timeout,
  }).catch(error => { throw new Error(String(error.stdout || error.message), { cause: error }); });
  return stdout;
}
