// Stamps the parts every page shares from templates/, so the sites can't drift apart (README.md "Shared header
// and footer"). Pages stay plain static HTML: this rewrites the regions between marker comments in place.
//   node stamp.mjs           rewrite every page under sites/
//   node stamp.mjs --check   change nothing; exit 1 if a page, the app list or a main-page card is out of date
//
// Regions (the marker lines stay; everything between them is generated):
//   <!-- BEGIN site-mark --> … <!-- END site-mark -->       start of the top bar's .wrap, on every page:
//       app sites get the small Xensoft mark and a "/" before the app's own brand (templates/mark.html);
//       xensoft.com and the 404 page get the Xensoft brand itself (templates/mark-studio.html).
//   <!-- BEGIN site-footer --> … <!-- END site-footer -->   the whole <footer> (templates/footer.html).
//
// --check also enforces a few page rules (see pageRules below).
//
// apps.json lists every app in footer order: { site: folder under sites/, name, released, soon?, collectsNoData? }.
// "collectsNoData": true puts a "Collects no data" badge (templates/no-data.html) on the app's main-page card and in
// the <!-- BEGIN no-data --> region of its home page's hero; set it only when the app's privacy policy says so.
// An app with "released": false is listed with the hidden attribute in every footer, and its card on the main page
// (sites/www/index.html, <li class="card app">) gets hidden too. "soon": true (optional) marks a listed app
// whose App Store listing isn't live yet: its card gets a "Coming soon" chip first in its .chips, and its card art
// and its home page's hero screenshot get an angled "Coming soon" band (data-soon on the card and on <body>). `unreleased`
// (deploy.sh) is a separate list: a site leaves it before App Review, while the app stays "released": false
// until it should show on the main page. "unlisted": true is for a site that is live but shown nowhere else (a
// tool for a few people, such as tideclock): no main-page card, and no line in any footer's app list.
// "footerLinks": [{ "href": "/about/", "label": "About and credits" }] (optional) adds links to that app's own footer
// column, after Home, Support and Privacy policy, on its pages only.
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const check = process.argv.includes("--check");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const template = (name) => read(`templates/${name}`).replace(/\n$/, "");
const fill = (text, values) => text.replace(/\{\{(\w+)\}\}/g, (_, key) => {
  if (!(key in values)) throw new Error(`templates: no value for {{${key}}}`);
  return values[key];
});
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

const problems = [];
const apps = JSON.parse(read("apps.json"));
const unreleased = read("unreleased").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
const folders = readdirSync(join(root, "sites")).filter((n) => statSync(join(root, "sites", n)).isDirectory());
const appFolders = folders.filter((n) => n !== "www" && n !== "shared");
for (const folder of appFolders) {
  if (!apps.some((a) => a.site === folder)) problems.push(`apps.json: no entry for sites/${folder}/`);
}
for (const app of apps) {
  if (!appFolders.includes(app.site)) problems.push(`apps.json: "${app.site}" has no sites/${app.site}/ folder`);
  if (typeof app.name !== "string" || typeof app.released !== "boolean") problems.push(`apps.json: "${app.site}" needs a name and released (true/false)`);
  if ("soon" in app && typeof app.soon !== "boolean") problems.push(`apps.json: "${app.site}" soon must be true or false`);
  if ("unlisted" in app && typeof app.unlisted !== "boolean") problems.push(`apps.json: "${app.site}" unlisted must be true or false`);
  if ("footerLinks" in app && !(Array.isArray(app.footerLinks) && app.footerLinks.every((l) =>
    l && typeof l.href === "string" && l.href.startsWith("/") && typeof l.label === "string" && l.label))) {
    problems.push(`apps.json: "${app.site}" footerLinks must be a list of { "href": "/path/", "label": "text" }`);
  }
  if ("collectsNoData" in app && typeof app.collectsNoData !== "boolean") problems.push(`apps.json: "${app.site}" collectsNoData must be true or false`);
  if (app.released && unreleased.includes(app.site)) problems.push(`apps.json: "${app.site}" is released but still in unreleased, so deploy.sh won't upload it`);
}
const appURL = (site) => `https://${site}.xensoft.com/`;

const li = (indent, href, label, { current = null, hidden = false } = {}) =>
  `${indent}<li${hidden ? " hidden" : ""}><a href="${esc(href)}"${current ? ` aria-current="${current}"` : ""}>${esc(label)}</a></li>`;

// What a page is: { kind: "www" | "app" | "shared", site, path } from its file under sites/.
function describe(rel) {
  const [site, ...rest] = rel.split("/");
  const path = `/${rest.join("/").replace(/index\.html$/, "")}`;
  return { kind: site === "www" ? "www" : site === "shared" ? "shared" : "app", site, path };
}

function footer(page) {
  const home = page.kind === "www" ? "/" : "https://xensoft.com/";
  const pad = "        ";
  const appItems = apps.filter((a) => !a.unlisted).map((a) => li(pad, appURL(a.site), a.name, {
    hidden: !a.released, current: page.kind === "app" && a.site === page.site ? "true" : null,
  })).join("\n");
  let local = "";
  if (page.kind === "app" || page.kind === "www") {
    const app = apps.find((a) => a.site === page.site);
    const links = page.kind === "app"
      ? [["/", "Home"], ["/support/", "Support"], ["/privacy/", "Privacy policy"],
        ...(app.footerLinks ?? []).map((l) => [l.href, l.label])]
      : [["/#apps", "Apps"], ["/#contact", "Contact"], ["/privacy/", "Privacy"]];
    local = fill(template("footer-local.html"), {
      LABEL: page.kind === "app" ? esc(`${app.name} site`) : "xensoft.com",
      TITLE: page.kind === "app" ? esc(app.name) : "xensoft.com",
      LINKS: links.map(([href, label]) => li(pad, href, label, { current: href === page.path ? "page" : null })).join("\n"),
    });
  }
  return fill(template("footer.html"), { HOME: home, APPS: appItems, LOCAL: local }).replace(/\n\n+/g, "\n");
}

function mark(page) {
  if (page.kind === "app") return template("mark.html");
  return fill(template("mark-studio.html"), { HOME: page.kind === "www" ? "/" : "https://xensoft.com/" });
}

// Replaces what sits between <!-- BEGIN name --> and <!-- END name -->, indented like the BEGIN line.
function stampRegion(text, name, body, rel) {
  const re = new RegExp(`([ \\t]*)<!-- BEGIN ${name} -->\\n[\\s\\S]*?([ \\t]*)<!-- END ${name} -->`);
  const match = text.match(re);
  if (!match) { problems.push(`sites/${rel}: no <!-- BEGIN ${name} --> … <!-- END ${name} --> markers`); return text; }
  const indent = match[1];
  const lines = body.split("\n").map((line) => (line ? indent + line : line)).join("\n");
  const middle = body ? `${lines}\n` : "";
  return text.replace(re, () => `${indent}<!-- BEGIN ${name} -->\n${middle}${indent}<!-- END ${name} -->`);
}

// Main-page cards: one <li class="card app"> per app, hidden exactly when the app isn't released, with the
// "Coming soon" chip and data-soon (the angled band over its art, in site.css) exactly when it's marked soon.
const soonChip = '<span class="chip chip-soon">Coming soon</span>';

// "Collects no data" badge (templates/no-data.html): only for apps with "collectsNoData": true in apps.json, which
// must match the app's own privacy policy. On the main-page card it sits above the chips (one line, between
// <!-- no-data --> and <!-- /no-data -->); on the app's home page it's the no-data region in the hero.
const noDataBadge = (app, variant) => fill(template("no-data.html"), {
  VARIANT: variant ? ` ${variant}` : "",
  PRIVACY: variant === "no-data-card" ? `${appURL(app.site)}privacy/` : "/privacy/",
});
function stampCards(text) {
  const seen = new Set();
  const out = text.replace(/<li class="card app"([^>]*)>([\s\S]*?)<\/li>/g, (whole, attrs, inner) => {
    const site = inner.match(/https:\/\/([a-z0-9-]+)\.xensoft\.com\//)?.[1];
    const app = apps.find((a) => a.site === site);
    if (!app) { problems.push(`sites/www/index.html: a card links to ${site ?? "no app"}, which isn't in apps.json`); return whole; }
    if (app.unlisted) problems.push(`sites/www/index.html: ${app.name} is unlisted in apps.json but has a card`);
    seen.add(site);
    const bare = attrs.replace(/\s+(hidden|data-soon)\b/g, "");
    let body = inner.split(soonChip).join("").replace(/<!-- no-data -->[\s\S]*?<!-- \/no-data -->/g, "");
    if (app.collectsNoData) {
      if (!body.includes('<div class="chips">')) problems.push(`sites/www/index.html: ${app.name}'s card has no <div class="chips"> for its Collects no data badge`);
      const badge = noDataBadge(app, "no-data-card").split("\n").map((l) => l.trim()).join("");
      body = body.replace('<div class="chips">', `<!-- no-data -->${badge}<!-- /no-data --><div class="chips">`);
    }
    if (app.soon) {
      if (!body.includes('<div class="chips">')) problems.push(`sites/www/index.html: ${app.name}'s card has no <div class="chips"> for its Coming soon chip`);
      body = body.replace('<div class="chips">', `<div class="chips">${soonChip}`);
    }
    return `<li class="card app"${bare}${app.soon ? " data-soon" : ""}${app.released ? "" : " hidden"}>${body}</li>`;
  });
  for (const app of apps) if (!seen.has(app.site) && !app.unlisted) problems.push(`sites/www/index.html: no card for ${app.name} (${appURL(app.site)})`);
  return out;
}

// App pages: <body data-app="<site>"> gets data-soon exactly when the app is marked soon (the angled band over its
// hero screenshot, in site.css).
function stampBody(text, page, rel) {
  const app = apps.find((a) => a.site === page.site);
  const match = text.match(/^[ \t]*<body\b([^>]*)>/m);
  if (!match) { problems.push(`sites/${rel}: no <body> tag`); return text; }
  if (!new RegExp(`data-app="${page.site}"`).test(match[1])) problems.push(`sites/${rel}: <body> needs data-app="${page.site}"`);
  const bare = match[1].replace(/\s+data-soon\b/g, "");
  const indent = match[0].slice(0, match[0].indexOf("<"));
  return text.replace(match[0], `${indent}<body${bare}${app?.soon ? " data-soon" : ""}>`);
}

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : name.endsWith(".html") ? [path] : [];
});
const pages = walk(join(root, "sites")).map((p) => relative(join(root, "sites"), p).split("\\").join("/")).sort();

// Page rules: every page uses the shared stylesheet and loads nothing from another site (the website privacy
// notice promises no third-party requests); every page but the 404 has a skip link, a viewport and a canonical.
function pageRules(rel, text) {
  const say = (msg) => problems.push(`sites/${rel}: ${msg}`);
  if (!text.includes('<link rel="stylesheet" href="/shared/site.css">')) say("doesn't link /shared/site.css");
  if (!/<meta name="viewport"/.test(text)) say("has no viewport meta tag");
  for (const m of text.matchAll(/<(script|link|img|iframe|source|video|audio|embed|object)\b[^>]*\b(src|href|srcset|data)="(https?:)?\/\/[^"]*"/g)) {
    const isCanonical = /rel="canonical"/.test(m[0]);
    if (!isCanonical) say(`loads from another site: ${m[0].slice(0, 90)}`);
  }
  if (/<iframe\b/.test(text)) say("has an iframe");
  if (/@import\s+url\(\s*["']?https?:/.test(text) || /url\(\s*["']?https?:/.test(text)) say("pulls CSS resources from another site");
  if (rel !== "shared/404.html") {
    if (!/<a class="skip" href="#main">/.test(text)) say('has no <a class="skip" href="#main"> link');
    if (!/<link rel="canonical" href="https:\/\/[^"]+">/.test(text)) say("has no canonical link");
  }
}

const changed = [];
for (const rel of pages) {
  const page = describe(rel);
  const before = read(`sites/${rel}`);
  pageRules(rel, before);
  let after = stampRegion(before, "site-mark", mark(page), rel);
  after = stampRegion(after, "site-footer", footer(page), rel);
  if (rel === "www/index.html") after = stampCards(after);
  if (page.kind === "app") after = stampBody(after, page, rel);
  if (page.kind === "app" && page.path === "/") {
    const app = apps.find((a) => a.site === page.site);
    after = stampRegion(after, "no-data", app?.collectsNoData ? noDataBadge(app, "") : "", rel);
  }
  if (after !== before) {
    changed.push(rel);
    if (!check) writeFileSync(join(root, "sites", rel), after);
  }
}

for (const p of problems) console.error(`✗ ${p}`);
if (check) {
  for (const rel of changed) console.error(`✗ sites/${rel} is out of date: run node stamp.mjs`);
  if (problems.length || changed.length) process.exit(1);
  console.log(`✓ ${pages.length} pages match templates/ and apps.json`);
} else {
  for (const rel of changed) console.log(`stamped sites/${rel}`);
  console.log(changed.length ? `${changed.length} of ${pages.length} pages updated` : `all ${pages.length} pages already up to date`);
  if (problems.length) process.exit(1);
}
