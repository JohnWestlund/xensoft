// Builds the site kit: one folder to publish as a claude.ai Artifact, so any session can browse the sites,
// see every asset and fetch the sources (README.md "Site kit").
//   node bundle.mjs [outDir] [--url https://claude.ai/artifact/...]     outDir defaults to build/web-kit
// Writes:
//   index.html   the kit page (from kit.html): pages, assets, color tokens, how to edit
//   preview/     sites/ with root-relative and xensoft.com links made relative, so the pages work side by side
//   src/         an exact copy of this repository (~/git/hub/xensoft, the source of truth), minus .git and build/
//   files.json   the publish list for the Artifact tool's `files` (with content types it can't infer)
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, posix, relative } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DOMAIN = "xensoft.com";
const web = fileURLToPath(new URL(".", import.meta.url));
const repo = web;
const args = process.argv.slice(2);
const urlAt = args.indexOf("--url");
const artifactURL = urlAt >= 0 ? args.splice(urlAt, 2)[1] : "";
const out = args[0] ?? join(repo, "build/web-kit");

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  if (name === ".DS_Store" || (dir === web && (name === ".git" || name === "build" || name === "node_modules" || name === "deploy.env"))) return [];
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : [path];
});
// HTML-escapes, and writes non-ASCII as entities so the kit reads right whatever charset it is served with.
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  .replace(/[^\x00-\x7f]/gu, (c) => `&#${c.codePointAt(0)};`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// src/: the repository as it is (no .git, no build output).
const sources = walk(web).map((path) => relative(web, path).split("\\").join("/")).sort();
for (const rel of sources) {
  mkdirSync(dirname(join(out, "src", rel)), { recursive: true });
  cpSync(join(web, rel), join(out, "src", rel));
}

// preview/: the sites with links that work from any base URL.
const sites = readdirSync(join(web, "sites")).filter((name) => statSync(join(web, "sites", name)).isDirectory());
const siteFiles = walk(join(web, "sites")).map((path) => relative(join(web, "sites"), path).split("\\").join("/")).sort();

// Target inside preview/ for a link written on `site` (null: leave the link alone).
function target(site, value) {
  const dir = (path) => (path.endsWith("/") ? `${path}index.html` : path);
  if (value.startsWith("/shared/")) return value.slice(1);
  if (value.startsWith("/") && !value.startsWith("//")) return dir(`${site}${value}`);
  const match = value.match(new RegExp(`^https://(?:([a-z0-9-]+)\\.)?${DOMAIN.replace(".", "\\.")}(/[^#?]*)?$`));
  if (!match) return null;
  const host = !match[1] || match[1] === "www" ? "www" : match[1];
  return sites.includes(host) ? dir(`${host}${match[2] ?? "/"}`) : null;
}

function rewrite(rel, text) {
  const [site] = rel.split("/");
  const from = posix.dirname(rel);
  const link = (value) => {
    const to = target(site, value);
    return to === null ? value : posix.relative(from, to) || posix.basename(to);
  };
  if (rel.endsWith(".css")) return text.replace(/url\("(\/[^"]+)"\)/g, (_, value) => `url("${link(value)}")`);
  // href/src in tags, except <link rel="canonical"> and <meta> (they name the live URLs on purpose).
  return text.replace(/<(?!link[^>]*rel="canonical"|meta)[a-z]+\b[^>]*>/g, (tag) =>
    tag.replace(/\b(href|src)="([^"]+)"/g, (_, attr, value) => `${attr}="${link(value)}"`));
}

for (const rel of siteFiles) {
  const dest = join(out, "preview", rel);
  mkdirSync(dirname(dest), { recursive: true });
  const ext = extname(rel);
  if (ext === ".html" || ext === ".css") writeFileSync(dest, rewrite(rel, readFileSync(join(web, "sites", rel), "utf8")));
  else cpSync(join(web, "sites", rel), dest);
}

// Image size from the file header (PNG, JPEG, WebP), for the asset list.
function imageSize(path) {
  const b = readFileSync(path);
  if (b.toString("ascii", 1, 4) === "PNG") return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i < b.length - 9;) {
      const marker = b[i + 1];
      if (marker >= 0xc0 && marker <= 0xc3) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  if (b.toString("ascii", 8, 12) === "WEBP") {
    const chunk = b.toString("ascii", 12, 16);
    if (chunk === "VP8 ") return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (chunk === "VP8L") { const v = b.readUInt32LE(21); return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1]; }
    if (chunk === "VP8X") return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  }
  return null;
}

const kb = (bytes) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`);
const images = new Set([".png", ".jpg", ".webp"]);
const pageTitle = (rel) => readFileSync(join(web, "sites", rel), "utf8").match(/<title>([^<]*)<\/title>/)?.[1] ?? rel;

// Pages: every index.html, then the 404 page.
const pages = siteFiles.filter((rel) => rel.endsWith(".html")).map((rel) => {
  const [site, ...rest] = rel.split("/");
  const path = rest.join("/").replace(/index\.html$/, "");
  const live = site === "shared" ? "any missing URL" : `https://${site === "www" ? "" : `${site}.`}${DOMAIN}/${path}`;
  return { rel, site, live, title: pageTitle(rel) };
});
// A site's home page shows its share image (og:image); inner pages and the 404 show their path.
const pageThumb = (p) => {
  if (p.rel !== `${p.site}/index.html`) return null;
  const og = readFileSync(join(web, "sites", p.rel), "utf8").match(/property="og:image" content="([^"]+)"/)?.[1];
  const to = og && target(p.site, og);
  return to ? `preview/${to}` : null;
};
// Sites listed in unreleased: kept in the kit, never uploaded by deploy.sh.
const unreleased = new Set(readFileSync(join(web, "unreleased"), "utf8").split("\n").map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#")));
const pagesHTML = pages.map((p) => {
  const art = pageThumb(p);
  const label = p.rel.split("/").slice(1, -1).join("/") || "404";
  return `
      <li class="page">
        <a href="preview/${esc(p.rel)}">
          <span class="thumb${art ? "" : " plain"}">${art ? `<img src="${art}" alt="" loading="lazy">` : `<span>/${esc(label)}/</span>`}</span>
          <span class="page-title">${esc(p.title)}</span>
        </a>
        <span class="page-meta">${esc(p.live)}${unreleased.has(p.site) ? " &#183; unreleased, not deployed" : ""}</span>
        <span class="page-meta mono">sites/${esc(p.rel)}</span>
      </li>`;
}).join("");

// Assets, grouped by site folder.
const assetsHTML = ["www", ...sites.filter((s) => s !== "www")].map((site) => {
  const rows = siteFiles.filter((rel) => rel.startsWith(`${site}/`) && !rel.endsWith(".html") && !rel.endsWith(".css"));
  const tiles = rows.map((rel) => {
    const path = join(web, "sites", rel);
    const size = images.has(extname(rel)) ? imageSize(path) : null;
    const preview = images.has(extname(rel))
      ? `<img src="preview/${esc(rel)}" alt="" loading="lazy">`
      : `<span class="ext">${esc(extname(rel).slice(1) || "file")}</span>`;
    return `
        <li class="asset">
          <a class="asset-thumb" href="preview/${esc(rel)}">${preview}</a>
          <span class="asset-name">${esc(posix.basename(rel))}</span>
          <span class="asset-meta">${size ? `${size[0]}&#215;${size[1]} &#183; ` : ""}${kb(statSync(path).size)}</span>
          <span class="asset-meta mono">${esc(rel)}</span>
        </li>`;
  }).join("");
  return `
      <section class="asset-group">
        <h3>${site === "www" ? `${DOMAIN} <span>sites/www/</span>` : site === "shared" ? `Shared by every site <span>sites/shared/</span>` : `${site}.${DOMAIN}${unreleased.has(site) ? " (unreleased)" : ""} <span>sites/${site}/</span>`}</h3>
        <ul class="assets">${tiles}
        </ul>
      </section>`;
}).join("");

// Color tokens from site.css.
const css = readFileSync(join(web, "sites/shared/site.css"), "utf8");
const tokensHTML = [...css.matchAll(/^\s+--([a-z-]+):\s*(#[0-9a-f]{6});/gim)].map(([, name, hex]) => `
        <li><span class="swatch" style="background:${hex}"></span><span class="mono">--${name}</span><span class="mono muted">${hex}</span></li>`).join("");

let commit = "";
try { commit = execFileSync("git", ["-C", repo, "log", "-1", "--format=%h %cs"], { encoding: "utf8" }).trim(); } catch {}
let dirty = false;
try { dirty = execFileSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" }).trim() !== ""; } catch {}
const kitURL = artifactURL || "this kit's claude.ai link";
const brief = `Use the Xensoft site kit at ${kitURL} as the starting point for website work. `
  + `Read it with the Artifact tool (action "read"), list its files (scope "files"), and fetch every path under src/ `
  + `with one read call ("paths"); that folder is the xensoft repository: sites/ holds the pages and assets, `
  + `README.md the hosting guide, DESIGN.md the design rules to follow. The top mark and footer of every page are `
  + `generated: edit templates/ or apps.json and run "node stamp.mjs", never the marked regions; check with `
  + `"node stamp.mjs --check" and "node check-links.mjs". Preview with "node serve.mjs" (http://localhost:8080 and http://<site>.localhost:8080). `
  + `To publish changes back to the kit, run "node bundle.mjs <outDir> --url ${kitURL}" and publish <outDir>/index.html `
  + `to that URL with root <outDir> and the files listed in <outDir>/files.json.`;

const kit = readFileSync(join(web, "kit.html"), "utf8")
  .replace("{{PAGES}}", pagesHTML)
  .replace("{{ASSETS}}", assetsHTML)
  .replace("{{TOKENS}}", tokensHTML)
  .replace("{{META}}", esc(`${siteFiles.length} site files \u00b7 ${commit ? `xensoft at ${commit}${dirty ? " plus uncommitted changes" : ""}` : "uncommitted"}`))
  .replace("{{BRIEF}}", esc(brief))
  .replace("{{KIT_URL}}", esc(kitURL));
writeFileSync(join(out, "index.html"), kit);

// Publish list: everything but the page itself, with the content types the Artifact tool can't infer.
const types = { ".mjs": "text/javascript", ".yaml": "text/plain", ".sh": "text/plain", ".md": "text/markdown", "": "text/plain" };
const files = walk(out).map((path) => relative(out, path).split("\\").join("/"))
  .filter((rel) => rel !== "index.html" && rel !== "files.json").sort()
  .map((rel) => (types[extname(rel)] ? { path: rel, contentType: types[extname(rel)] } : { path: rel }));
writeFileSync(join(out, "files.json"), JSON.stringify(files, null, 1));
console.log(`${out}: index.html + ${files.length} files (${pages.length} pages, ${sources.length} sources)`);
