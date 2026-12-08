import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Give the offline fixture the inventory that managed installation would publish for SDK discovery. */
export async function installFixtureGraph(workspace: string): Promise<string> {
  const directory = path.join(workspace, '.agents', 'pm', 'extensions', 'pm-graph');
  await mkdir(directory, { recursive: true });
  const modules = path.resolve('node_modules');
  await cp(path.join(modules, 'pm-graph'), directory, { recursive: true, filter: source => path.basename(source) !== 'node_modules' });
  await symlink(modules, path.join(directory, 'node_modules'), 'junction');
  // Measure real registrations in a fresh process. Browser reads never load the extension.
  const contributions: unknown = JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL('./extension-item-inventory.ts', import.meta.url)), workspace,
  ], { encoding: 'utf8', timeout: 30_000 }));
  const manifestPath = path.join(directory, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
  await writeFile(manifestPath, JSON.stringify({ ...manifest, contributions }));
  return directory;
}
