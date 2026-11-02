// Checks the CloudFront router in site.yaml: node web/infra/test-router.mjs
import assert from "node:assert/strict";
import { loadRouter, viewerRequest } from "./router.mjs";

const handler = loadRouter("westlund.us");
const route = (host, uri) => {
  const result = handler(viewerRequest(host, uri));
  return result.statusCode ? `${result.statusCode} ${result.headers.location.value}` : result.uri;
};

const cases = [
  ["westlund.us", "/", "/www/index.html"],
  ["westlund.us", "/app-ads.txt", "/www/app-ads.txt"],
  ["WESTLUND.US", "/img/favicon.png", "/www/img/favicon.png"],
  ["www.westlund.us", "/apps/", "301 https://westlund.us/apps/"],
  ["backingup.westlund.us", "/", "/backingup/index.html"],
  ["backingup.westlund.us", "/privacy/", "/backingup/privacy/index.html"],
  ["backingup.westlund.us", "/privacy", "301 https://backingup.westlund.us/privacy/"],
  ["backingup.westlund.us", "/app-ads.txt", "/backingup/app-ads.txt"],
  ["backingup.westlund.us", "/img/shots/menu.webp", "/backingup/img/shots/menu.webp"],
  ["backingup.westlund.us", "/shared/site.css", "/shared/site.css"],
  ["a.b.westlund.us", "/", "/www/index.html"],
  ["evilwestlund.us", "/", "/www/index.html"],
  ["", "/", "/www/index.html"],
];

for (const [host, uri, expected] of cases) {
  assert.equal(route(host, uri), expected, `${host}${uri}`);
}
console.log(`router: ${cases.length} cases OK`);
