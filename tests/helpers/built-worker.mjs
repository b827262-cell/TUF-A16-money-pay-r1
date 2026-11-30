import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

export function createBuiltWorker() {
  const modulesRoot = fileURLToPath(new URL("../../dist/server/", import.meta.url));
  const entry = join(modulesRoot, "index.js");
  // Explicit registration includes Vinext's dynamically imported SSR navigation chunks.
  const chunks = readdirSync(modulesRoot, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile() && file.name.endsWith(".js"))
    .map((file) => join(file.parentPath, file.name))
    .filter((path) => path !== entry);
  return new Miniflare({
    modulesRoot,
    modules: [entry, ...chunks].map((path) => ({ type: "ESModule", path })),
    compatibilityDate: "2026-05-22",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["BUCKET"],
  });
}
