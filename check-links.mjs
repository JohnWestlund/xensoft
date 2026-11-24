// Loads every page of every site through the local preview (the same router as CloudFront) and checks that each
// link and image on it resolves: root-relative paths on the same host, https://<site>.xensoft.com/… on that site.
//   node check-links.mjs          starts its own preview on port 8099 and stops it after
// Exits 1 if a page or a link doesn't answer 200 (a missing page must answer 404 with the shared 404 page).
import http from "node:http";
import { spawn } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const port = 8099;
const server = spawn(process.execPath, [join(root, "serve.mjs"), String(port)], { stdio: "ignore" });
const get = (host, path) => new Promise((resolve) => {
  http.get({ host: "127.0.0.1", port, path, headers: { host: `${host}:${port}` } }, (res) => {
    let body = "";
    res.on("data", (chunk) => (body += chunk));
    res.on("end", () => resolve({ status: res.statusCode, body }));
  }).on("error", (error) => resolve({ status: error.code, body: "" }));
});
for (let i = 0; i < 50 && (await get("localhost", "/")).status !== 200; i++) await new Promise((r) => setTimeout(r, 100));

// Every index.html under sites/<site>/ is a page at <site>.localhost (www: plain localhost).
const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
const pages = walk(join(root, "sites")).filter((p) => p.endsWith("index.html")).map((p) => {
  const [site, ...rest] = relative(join(root, "sites"), p).split(/[\\/]/);
  return [site === "www" ? "localhost" : `${site}.localhost`, `/${rest.slice(0, -1).map((s) => `${s}/`).join("")}`];
});
pages.push(["localhost", "/no-such-page/"]);

let problems = 0, checked = 0;
const seen = new Map();
for (const [host, path] of pages) {
  const page = await get(host, path);
  const expected = path === "/no-such-page/" ? 404 : 200;
  if (page.status !== expected) { console.error(`✗ ${host}${path} answered ${page.status}`); problems++; }
  for (const [, ref] of page.body.matchAll(/\b(?:href|src)="([^"#]+)(?:#[^"]*)?"/g)) {
    let h = host, p = ref;
    const m = ref.match(/^https:\/\/(?:([a-z0-9-]+)\.)?xensoft\.com(\/[^"]*)?$/);
    if (m) { h = m[1] && m[1] !== "www" ? `${m[1]}.localhost` : "localhost"; p = m[2] ?? "/"; }
    else if (!ref.startsWith("/") || ref.startsWith("//")) continue;
    const key = `${h}${p}`;
    if (!seen.has(key)) { seen.set(key, (await get(h, p)).status); checked++; }
    if (seen.get(key) !== 200) { console.error(`✗ ${host}${path} links to ${ref}: ${seen.get(key)}`); problems++; }
  }
}
server.kill();
console.log(`${problems ? "✗" : "✓"} ${pages.length} pages, ${checked} distinct links, ${problems} problems`);
process.exit(problems ? 1 : 0);
