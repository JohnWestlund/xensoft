// Loads the CloudFront router function from site.yaml (between "// BEGIN router" and "// END router") so the
// local preview (web/serve.mjs) and the test (test-router.mjs) run exactly the code CloudFront runs.
import { readFileSync } from "node:fs";

export function loadRouter(apex) {
  const yaml = readFileSync(new URL("./site.yaml", import.meta.url), "utf8");
  const match = yaml.match(/\/\/ BEGIN router\n([\s\S]*?)\/\/ END router/);
  if (!match) throw new Error("site.yaml: router markers not found");
  const code = match[1].replaceAll("${DomainName}", apex);
  return new Function(`${code}\nreturn handler;`)();
}

// A CloudFront viewer-request event for a host and path.
export function viewerRequest(host, uri) {
  return { request: { method: "GET", uri, querystring: {}, headers: { host: { value: host } } } };
}
