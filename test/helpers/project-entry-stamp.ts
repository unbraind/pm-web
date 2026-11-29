import fs from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';

/** Resolve an existing ancestor even when the project owner directory has yet to be created. */
function physicalParent(parent: string): string {
  try { return fs.realpathSync(parent); }
  catch (error) {
    const ancestor = path.dirname(parent);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || ancestor === parent) throw error;
    return path.join(physicalParent(ancestor), path.basename(parent));
  }
}

/** Report a new inode for one synthetic directory while keeping all filesystem paths and bytes intact. */
export function reportChangedInode(t: TestContext, directory: string, changed: () => boolean): void {
  const entry = path.join(physicalParent(path.resolve(path.dirname(directory))), path.basename(directory));
  t.mock.method(fs.promises, 'lstat', new Proxy(fs.promises.lstat, {
    async apply(target, receiver, args) {
      const info = await Reflect.apply(target, receiver, args);
      if (String(args[0]) === entry && typeof info.ino === 'bigint' && changed()) info.ino += 1n;
      return info;
    },
  }));
}
