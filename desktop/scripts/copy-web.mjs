// Copies the shared web app (repo root) into desktop/web, which electron-builder ships as resources/web.
import { cpSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(desktop, "..");
const out = join(desktop, "web");
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const item of ["index.html", "artifact.html", "sandbox.html", "style.css", "app.js", "manifest.webmanifest", "js", "vendor", "icons"]) {
  cpSync(join(root, item), join(out, item), { recursive: true });
}
console.log("Copied web app to", out);
