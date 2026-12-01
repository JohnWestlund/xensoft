---
name: xensoft-site
description: Change John Westlund's Xensoft websites (xensoft.com and every <app>.xensoft.com app site) without drifting from their design. Use whenever a session in any project needs to touch an app's website, privacy policy, support page or FAQ, screenshots, share image, App Store button or release status, or the xensoft.com main page — for example "update the privacy policy on the site", "the app now collects X, fix the website", "add this FAQ to the support page", "new screenshots for the site", "the app is released, update the website", "change the footer", "the website says Y but the app does Z". For a brand-new app's site, use xensoft-new-app-site instead.
---

# Changing the Xensoft sites

The sites are plain static HTML in one repository, `~/git/hub/xensoft` (the source of truth; it deploys to
S3 + CloudFront). App repositories keep only the App Store side; website changes always land in that repository,
even when the session is working in an app's repo.

## Before editing

1. Make sure you can reach `~/git/hub/xensoft`. If this session's working directory is another project, ask for
   access to that folder (or work there with absolute paths). If it doesn't exist on this machine, stop and ask:
   the site kit Artifact (link in its `README.md`, "Site kit") has a copy, but changes made there must be copied
   back to the repo to go live.
2. Run `git -C ~/git/hub/xensoft status --short`. If there are uncommitted changes you didn't make, another
   session may own them: tell the user before touching the same files.
3. Read `DESIGN.md` (the design rules; they win over what you'd otherwise do) and the parts of `README.md` that
   matter for the change. Read the page you're changing in full, and one sibling page for comparison.

## Rules that keep the sites consistent

- **Never hand-edit between `<!-- BEGIN site-mark -->`/`<!-- END site-mark -->` or
  `<!-- BEGIN site-footer -->`/`<!-- END site-footer -->`.** Those regions are generated. To change the footer or
  the top mark, edit `templates/` (all sites) or `apps.json` (the app list), then run `node stamp.mjs`.
- **Never toggle `hidden` on main-page cards or footer links by hand.** `apps.json` `"released"` drives it.
- **No new stylesheets, scripts, fonts or images from other sites**, no analytics, no embeds, no cookies. The
  website privacy notice promises this; `stamp.mjs --check` enforces it.
- **Shared look changes go in `sites/shared/site.css`** and must be checked on every site. Page-only CSS stays in
  that page's `<style>` and uses the tokens in `DESIGN.md`.
- **Facts must match the shipping app.** Privacy and support text come from the app's code, its App Store
  privacy label and its settings screens. If this session is in the app's repo, read the code to confirm; if a
  fact can't be confirmed, ask the user rather than guess.
- **Don't deploy (`./deploy.sh`), push, or commit** unless the user asks. Leave the change in the working tree
  and say so.

## Common changes

**Privacy policy** (`sites/<app>/privacy/index.html`): update the section(s) that changed and the "short
version" summary if it's affected; set the `.meta` line's "Effective" date to today; keep the numbered table of
contents in sync with the `h2`s. Keep the shared boilerplate (Who we are, When you contact us, Changes) worded
like the other apps' policies. If the change affects the App Store privacy label or an AdMob consent message,
tell the user those need updating too.

**Support page / FAQ** (`sites/<app>/support/index.html`): add questions as `<details class="faq">` in the right
group; settings paths as `<span class="path">Settings → …</span>`.

**Screenshots** (`sites/<app>/img/shots/*.webp`): real captures from the simulator or a device, converted with
`cwebp -q 82` (or `magick … -quality 82`), each about 10–60 KB. Keep the `.phone` frame's `aspect-ratio` equal to
the capture's ratio; update `width`/`height`, `alt` and the `<figcaption>`.

**App release:**
- Before App Review: remove the app's line from `unreleased` (so `deploy.sh` uploads its site).
- On release day: set `"released": true` in `apps.json`, run `node stamp.mjs` (unhides its main-page card and every
  footer link; dropping `"soon"` there removes the "Coming soon" chip and the angled band from its card and hero),
  and replace the "Coming soon" `<span class="btn stacked" aria-disabled="true">` on its home page
  with Apple's App Store badge linking to the listing. Uncomment the Smart App Banner meta tag with the numeric
  app ID if the page has one.

**Collecting data, or stopping:** if an app starts sending any data (analytics, crash reporting, an ads SDK), remove
`"collectsNoData"` from its `apps.json` entry and run `node stamp.mjs` before deploying, together with the privacy
policy change; add it only when the app collects nothing.

**Main page** (`sites/www/index.html`): app cards keep their structure (art, icon, `h2`, one-sentence pitch,
chips, Visit site / Support / Privacy, and Apple's App Store badge once the app's listing is live) and their own `--accent`. One card per app, in `apps.json` order.

## Verify (every time)

Run from `~/git/hub/xensoft`:

```bash
node stamp.mjs
```

```bash
node stamp.mjs --check
```

```bash
node check-links.mjs
```

```bash
node infra/test-router.mjs
```

Then preview with `node serve.mjs` and look at each page you changed at 1280px, 375px and 320px wide
(`http://localhost:8080`, `http://<app>.localhost:8080`): no horizontal scroll, the top bar on one line, images
loaded, the text reads right. If you changed `site.css` or `templates/`, look at one page of every site plus the
404 page (`http://localhost:8080/nope`).

## Afterwards

- If the change adds a file type, a page or a step to the workflow, update `README.md` (and `DESIGN.md` if a rule
  changed, with the user's agreement).
- Refresh the site kit Artifact if the user uses it: `node bundle.mjs build/web-kit --url <kit link from
  README.md>`, then publish `build/web-kit/index.html` to that link with root `build/web-kit` and the files in
  `build/web-kit/files.json`.
- Tell the user what changed, that it's not deployed, and offer to deploy it (see "Deploying").

## Deploying (only when the user asks)

`./deploy.sh` in `~/git/hub/xensoft` uploads `sites/` to S3 and clears the CloudFront cache. It handles the AWS
account by itself, so don't set or pass AWS profiles, regions or config files:

- It reads `deploy.env` (git ignores it; this Mac's copy points at the `xensoft-deploy` profile saved with the work
  AWS setup in `~/aws-gov/`). It ignores the calling shell's AWS settings, which on this Mac default to a GovCloud
  work account, forces `us-east-1`, and stops before uploading unless it's signed in to the sites' account
  (672818891691) as shown on its first line: `Signed in as arn:aws:iam::672818891691:user/xensoft-deploy`.
- Steps: commit first if the user wants a record, run `node stamp.mjs --check` and `node check-links.mjs`, then
  `./deploy.sh --dry-run`. Show the user what it would upload or delete per site folder, and look at the list
  yourself: anything you didn't expect (another session's uncommitted work, a deletion) is a question for the user,
  not something to deploy. Then `./deploy.sh`, and check the changed URLs with `curl -s -o /dev/null -w '%{http_code}'`.
- If it stops with "Can't sign in": `deploy.env` is missing (copy `deploy.env.example`), or the `xensoft-deploy`
  key is gone from its credentials file. Never ask the user for keys and never type them: they create a new access
  key for the IAM user `xensoft-deploy` in the IAM console and save it themselves with
  `aws configure --profile xensoft-deploy` (README.md "Deploying").
- If it fails with AccessDenied, the deploy user's policy (`infra/deploy-policy.json`) lacks something
  `deploy.sh` now uses. Tell the user; don't switch to the root profile to get around it.
- Infrastructure changes (`infra/site.yaml`, DNS, billing) are not deploys. They need the account's admin sign-in
  and the user's explicit go-ahead for each change.
