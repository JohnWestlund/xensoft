// Checks the CloudFront router in site.yaml: node web/infra/test-router.mjs
import assert from "node:assert/strict";
import { loadRouter, viewerRequest } from "./router.mjs";

const handler = loadRouter("xensoft.com");
const route = (host, uri) => {
  const result = handler(viewerRequest(host, uri));
  return result.statusCode ? `${result.statusCode} ${result.headers.location.value}` : result.uri;
};

const cases = [
  ["xensoft.com", "/", "/www/index.html"],
  ["xensoft.com", "/app-ads.txt", "/www/app-ads.txt"],
  ["XENSOFT.COM", "/img/favicon.png", "/www/img/favicon.png"],
  ["www.xensoft.com", "/apps/", "301 https://xensoft.com/apps/"],
  ["backingup.xensoft.com", "/", "/backingup/index.html"],
  ["backingup.xensoft.com", "/privacy/", "/backingup/privacy/index.html"],
  ["backingup.xensoft.com", "/privacy", "301 https://backingup.xensoft.com/privacy/"],
  ["backingup.xensoft.com", "/app-ads.txt", "/backingup/app-ads.txt"],
  ["backingup.xensoft.com", "/img/shots/menu.webp", "/backingup/img/shots/menu.webp"],
  ["backingup.xensoft.com", "/shared/site.css", "/shared/site.css"],
  ["deckhand.xensoft.com", "/", "/deckhand/index.html"],
  ["deckhand.xensoft.com", "/support", "301 https://deckhand.xensoft.com/support/"],
  ["a.b.xensoft.com", "/", "/www/index.html"],
  ["evilxensoft.com", "/", "/www/index.html"],
  ["", "/", "/www/index.html"],
];

for (const [host, uri, expected] of cases) {
  assert.equal(route(host, uri), expected, `${host}${uri}`);
}
console.log(`router: ${cases.length} cases OK`);
