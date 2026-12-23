import assert from 'node:assert/strict';

/** Require one CLI process to exit unsuccessfully and to print its reason. */
export async function assertCliRefusal(run: Promise<unknown>, reason: RegExp): Promise<void> {
  await assert.rejects(run, error => {
    const result = error as { stdout: string; stderr: string; code: number };
    assert.notEqual(result.code, 0);
    assert.match(result.stdout + result.stderr, reason);
    return true;
  });
}
