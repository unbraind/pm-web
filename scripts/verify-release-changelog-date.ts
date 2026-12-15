import { resolve } from "node:path";
import { main } from "pm-ops/release-changelog-date";
import { isMainInvocation } from "./main-invocation.ts";

if (isMainInvocation(process.argv, import.meta.url)) {
  main(resolve(import.meta.dirname, ".."), new Date().toISOString().slice(0, 10));
}
