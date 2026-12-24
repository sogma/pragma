// Queues pages from a process of its own: argv is the space, the site's
// folder, a name for the pages and how many.
import { once } from "node:events";
import { addPendingEntry } from "../../src/server/sites.ts";

const [root, site, name, count] = process.argv.slice(2);
const start = once(process, "message");
process.send?.("ready");
await start;
for (let at = 0; at < Number(count); at++) await addPendingEntry(root, site, { op: "publish", id: `${name}-${at}` });
process.disconnect?.();
