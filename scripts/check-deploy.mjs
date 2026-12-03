/**
 * Fail fast if a production build is missing deployment-critical files.
 * Run after `npm run build` with `npm run check:deploy`.
 */
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

const dist = join(process.cwd(), "dist");
const requiredFiles = [
  "index.html",
  "404.html",
  "200.html",
  "manifest.webmanifest",
  "sw.js",
  "favicon.svg",
  "robots.txt",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "icons/apple-touch-icon.png",
  "_redirects",
  "_headers",
  ".nojekyll",
];

const missing = [];
for (const file of requiredFiles) {
  try {
    const info = await stat(join(dist, file));
    if (!info.isFile() || (info.size === 0 && file !== ".nojekyll")) {
      missing.push(`${file} (empty)`);
    }
  } catch {
    missing.push(file);
  }
}

if (missing.length > 0) {
  console.error(`Deployment check failed. Missing from dist/: ${missing.join(", ")}`);
  process.exit(1);
}

const html = await readFile(join(dist, "index.html"), "utf8");
if (!html.includes('id="root"') || !html.includes('type="module"')) {
  console.error("Deployment check failed: dist/index.html does not look like the built app shell.");
  process.exit(1);
}

const manifest = JSON.parse(await readFile(join(dist, "manifest.webmanifest"), "utf8"));
if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
  console.error("Deployment check failed: manifest.webmanifest has no icons.");
  process.exit(1);
}

const sw = await readFile(join(dist, "sw.js"), "utf8");
if (!sw.includes("budgit-shell-")) {
  console.error("Deployment check failed: dist/sw.js does not look like the budgIT service worker.");
  process.exit(1);
}

console.log(
  `Deployment check passed: ${requiredFiles.length} required files, app shell, manifest and service worker are present.`,
);
