import fs from 'node:fs';
import type { TestContext } from 'node:test';

/** Report a new inode for one synthetic directory while keeping all filesystem paths and bytes intact. */
export function reportChangedInode(t: TestContext, directory: string, changed: () => boolean): void {
  t.mock.method(fs.promises, 'lstat', new Proxy(fs.promises.lstat, {
    async apply(target, receiver, args) {
      const info = await Reflect.apply(target, receiver, args);
      if (String(args[0]) === directory && typeof info.ino === 'bigint' && changed()) info.ino += 1n;
      return info;
    },
  }));
}
