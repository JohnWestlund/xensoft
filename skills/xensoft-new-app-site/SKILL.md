---
name: xensoft-new-app-site
description: Create the website for a new John Westlund / Xensoft app at <app>.xensoft.com — home page, privacy policy and support page, icons, screenshots and share image — matching the existing app sites and listed on xensoft.com. Use when an app project needs its website, App Store privacy policy URL or support URL for the first time, e.g. "make a website for this app", "we need a privacy policy and support page for App Store review", "add this app to xensoft.com". For changes to an app that already has a site, use xensoft-site.
---

# A new app site on xensoft.com

Every app gets `https://<site>.xensoft.com/` with three pages (home, `/privacy/`, `/support/`), a card on
xensoft.com, and a line in every site's footer. The sites live in `~/git/hub/xensoft` (static HTML, no build step);
the app's own repository only provides facts and images. A new subdomain needs no DNS or AWS change.

Read the `xensoft-site` skill's "Before editing" and "Rules" sections first, then `DESIGN.md` and `README.md`
("Adding another app") in `~/git/hub/xensoft`. Follow those rules throughout.

## 1. Gather the facts (from the app's repo; ask for what you can't find)

Write these down before touching the website:

- **Names:** full App Store name ("Moonbubble Lullabies"), short name for the bar and footer ("Moonbubble"), and
  the site folder: lowercase letters, digits, hyphens ("moonbubble").
- **Pitch:** one-sentence pitch for the main-page card; a tagline for the `<title>`; 3–6 real features.
- **Platforms and price:** iPhone/iPad, minimum iOS, free / paid / in-app purchases.
- **Look:** the app's main colors (from its asset catalog or theme code) for the hero, the card `--accent` and
  `theme-color`. The icon: the 1024px AppIcon from the asset catalog.
- **Privacy facts, from the code:** accounts? ads (AdMob → keep `app-ads.txt`, consent message, data table)?
  analytics or crash SDKs? network calls? permissions (camera, location, local network, photos…) and why? on-device
  storage, iCloud, purchases, children's audience. These must agree with the App Store privacy label; if the label
  isn't decided yet, say so to the user.
- **Support:** the FAQ the app needs (where settings live, how to restore purchases, known limits).
- **Status:** not yet in review (→ `unreleased`), or about to go to review (deployable, still hidden).

## 2. Scaffold from the closest existing site

Copy `sites/moonbubble/` for an app without ads, `sites/deckhand/` for an app with AdMob:

```bash
cp -R ~/git/hub/xensoft/sites/moonbubble ~/git/hub/xensoft/sites/<site>
```

Then, in `~/git/hub/xensoft`:

- Rewrite all three pages' content for the new app: `<title>`, description, canonical and `og:` URLs, the
  JSON-LD block, hero, features, gallery, the fair/privacy section, the privacy policy (keep its section order and
  shared boilerplate, change the facts and the Effective date) and the support FAQ. Keep the page structure,
  class names, the skip link and the marker comments. Leave the "Coming soon" App Store button until release.
- Replace the old app's palette in the home page `<style>` with the new app's own custom properties; keep the
  shared tokens for text, cards and outlines (`DESIGN.md`, "Each app's own look"). Set `<body data-app="<site>">`
  on all three pages and add the app's `body[data-app="<site>"]` line (accent, link, tint, status-line path) to
  `sites/shared/site.css`; change the hero's `.cmd` line to `open <site>`.
- Remove anything that doesn't apply (an `app-ads.txt` for an app without ads; sections about the old app's
  features).
- Add `{ "site": "<site>", "name": "<short name>", "released": false }` to `apps.json`. Add
  `"collectsNoData": true` only if the app has no ads, analytics, crash-reporting or other SDK that sends data and
  its privacy policy says it collects nothing; it puts a "Collects no data" badge on its card and home page. Keep
  the `<!-- BEGIN no-data -->` / `<!-- END no-data -->` markers in the home page's hero.
- Add `<site>` to `unreleased` unless the app is going to App Review now.
- Add a card to `sites/www/index.html`, copied from an existing card, in `apps.json` order, with its own
  `--accent`.

## 3. Images

From the 1024px icon (`magick` and `cwebp` are installed):

```bash
magick icon-1024.png -resize 64x64 sites/<site>/img/favicon.png
```

and likewise `apple-touch-icon.png` (180), `icon-256.png`, `icon-512.png` in `sites/<site>/img/`, and
`sites/www/img/<site>-icon.png` (256). Screenshots: real simulator captures (`xcrun simctl io booted screenshot`),
cropped to the screen, converted to WebP (`cwebp -q 82`) in `sites/<site>/img/shots/`, then the `.phone`
`aspect-ratio` set to their ratio. Share image `og.jpg` and the card banner `sites/www/img/<site>-banner.jpg`:
1200×630 JPEG under 100 KB in the app's palette with its icon and name (render with `magick` using
`sites/shared/fonts/LilitaOne-Regular.ttf`); the banner and `og.jpg` may be the same picture. Never mock up
screens that the app doesn't have.

## 4. Stamp and verify

```bash
node stamp.mjs
```

```bash
node stamp.mjs --check
```

```bash
node check-links.mjs
```

Preview with `node serve.mjs`: `http://<site>.localhost:8080/`, `/privacy/`, `/support/` at 1280, 375 and 320px
wide; the new card on `http://localhost:8080` (unhide it temporarily in your browser's inspector, not in the file).
Check the bar fits on one line at 320px and the gallery scrolls sideways without the page scrolling.

## 5. Finish

- Add the site's rows to `README.md`'s table (and the "unreleased today" sentence if it applies).
- Give the user the URLs for App Store Connect: Privacy Policy URL `https://<site>.xensoft.com/privacy/`,
  Support URL `https://<site>.xensoft.com/support/`, Marketing URL `https://<site>.xensoft.com/`.
- Remind them: before App Review, remove `<site>` from `unreleased` and deploy; on release day follow
  `xensoft-site` ("App release").
- Don't deploy, push or commit unless asked. When asked, deploy the way the `xensoft-site` skill's "Deploying"
  section says (`./deploy.sh --dry-run`, then `./deploy.sh`; it finds the AWS account itself). Refresh the site kit if they use it (see `xensoft-site`).
