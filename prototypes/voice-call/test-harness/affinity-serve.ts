// A test copy of Pi Pocket for the affinity test, as serve-copy.ts, with the drop-in from the folder in AFFINITY_EXT
// (default: this worktree's ext/). The old arm points it at a folder with the base commit's voice-call-proto.ts.
//   cd /home/nohj/pi-pocket && AFFINITY_EXT=<folder> node <this file> <port> <ip>
import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { root } from "/home/nohj/pi-pocket/test/helpers.ts";

const from = process.env.AFFINITY_EXT || join(dirname(fileURLToPath(import.meta.url)), "..", "ext");
const ext = join(root, "data", "extensions");
mkdirSync(ext, { recursive: true });
cpSync(from, ext, { recursive: true });
await import("/home/nohj/pi-pocket/test/serve.ts");
