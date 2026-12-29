// Puts Viewzo's name, icon and gate on the OpenReel build.
//   node viewzo.mjs <dist> <api url> <studio folder>
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dist, apiUrl, here] = process.argv.slice(2);
const api = apiUrl.replace(/\/+$/, "");
// api.viewzo.app -> viewzo.app, api-beta.viewzo.app -> beta.viewzo.app.
const home = api.replace("://api-", "://").replace("://api.", "://");

const file = join(dist, "index.html");
let html = readFileSync(file, "utf8");
const ENTRY = /\s*<script data-openreel-entry type="module" crossorigin src="([^"]+)"><\/script>/;
const entry = html.match(ENTRY);
if (!entry || !/<title>[^<]*<\/title>/.test(html)) {
  throw new Error("index.html of OpenReel changed: entry script or title not found");
}
// The gate starts the editor itself once the module is on.
html = html.replace(ENTRY, "");

const gate = readFileSync(join(here, "gate.js"), "utf8")
  .replaceAll("__VIEWZO_API__", api)
  .replaceAll("__VIEWZO_HOME__", home)
  .replaceAll("__OPENREEL_ENTRY__", entry[1]);

html = html
  .replace('<html lang="en">', '<html lang="fr">')
  .replace(/<title>[^<]*<\/title>/, "<title>Studio vidéo · Viewzo</title>")
  .replace(/<meta name="description" content="[^"]*"/, '<meta name="description" content="Le studio vidéo de Viewzo : coupe, titre et exporte tes vidéos dans ton navigateur."')
  .replace(/<meta name="theme-color" content="[^"]*"/, '<meta name="theme-color" content="#7c3aed"')
  // The gate runs before anything else and starts the editor itself.
  .replace("<head>", `<head>\n    <script>${gate}</script>`);
writeFileSync(file, html);

copyFileSync(join(here, "viewzo-icon.svg"), join(dist, "favicon.svg"));

const manifestFile = join(dist, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
Object.assign(manifest, {
  name: "Studio vidéo · Viewzo",
  short_name: "Studio Viewzo",
  description: "Le studio vidéo de Viewzo, basé sur OpenReel Video (MIT).",
  theme_color: "#7c3aed",
});
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));

// Workers serve the single-page app themselves (wrangler.jsonc); the Pages
// rewrite of every path to index.html would loop there.
rmSync(join(dist, "_redirects"), { force: true });

// OpenReel's Pages functions (media sharing) are not deployed: static files only.
console.log(`Studio ready for ${api} (home ${home})`);
