/**
 * Add the small extras static hosts expect after Vite has written `dist/`.
 *
 * - `404.html`: SPA fallback for GitHub Pages and hosts that use a custom 404.
 * - `200.html`: SPA fallback for Surge and similar static hosts.
 * - `.nojekyll`: tells GitHub Pages to serve files whose names start with `_`
 *   (for example `_headers` and `_redirects`).
 */
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const dist = join(process.cwd(), "dist");
const index = join(dist, "index.html");

await copyFile(index, join(dist, "404.html"));
await copyFile(index, join(dist, "200.html"));
await writeFile(join(dist, ".nojekyll"), "");

console.log("Postbuild: created dist/404.html, dist/200.html and dist/.nojekyll.");
