// Local preview with the same host routing as CloudFront (the router is read from infra/site.yaml).
//   node serve.mjs [port]      then open http://localhost:8080 and http://<app>.localhost:8080
// Browsers resolve *.localhost to this machine, so each subdomain works like it will on the real domain.
import { createServer } from "node:http";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRouter, viewerRequest } from "./infra/router.mjs";

const port = Number(process.argv[2] ?? 8080);
const sites = fileURLToPath(new URL("./sites", import.meta.url));
const handler = loadRouter("localhost");
const types = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".txt": "text/plain; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
  ".svg": "image/svg+xml", ".ttf": "font/ttf", ".json": "application/json", ".wasm": "application/wasm",
};

async function send(res, status, path) {
  const body = await readFile(path);
  res.writeHead(status, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  res.end(body);
}

createServer(async (req, res) => {
  const host = (req.headers.host ?? "localhost").replace(/:\d+$/, "");
  const result = handler(viewerRequest(host, decodeURIComponent(new URL(req.url, "http://x").pathname)));
  if (result.statusCode) {
    // Redirects name https://<host>; keep the preview on plain http and this port.
    const location = result.headers.location.value.replace(/^https:\/\/([^/]+)/, `http://$1:${port}`);
    res.writeHead(result.statusCode, { location }).end();
    return;
  }
  const path = normalize(join(sites, result.uri));
  try {
    if (!path.startsWith(sites)) throw new Error("outside sites");
    await send(res, 200, path);
  } catch {
    await send(res, 404, join(sites, "shared/404.html"));
  }
}).listen(port, () => {
  console.log(`http://localhost:${port}  (xensoft.com)`);
  for (const site of readdirSync(sites, { withFileTypes: true })) {
    if (site.isDirectory() && site.name !== "www" && site.name !== "shared") {
      console.log(`http://${site.name}.localhost:${port}  (${site.name}.xensoft.com)`);
    }
  }
});
