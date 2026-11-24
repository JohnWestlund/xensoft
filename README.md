# xensoft.com sites

Static sites for the developer domain and one subdomain per app, all served by one private S3 bucket behind one
CloudFront distribution. This repository (`~/git/hub/xensoft`) is the source of truth for every app's site; the
app repositories (Deckhand in `CED`, Backing Up, Moonbubble in `Lullaby`, CRTerminal in `cTerm`) keep only the App Store side. Run the
commands below from the repository root. Node is the only tool needed (no dependencies).

| URL | Folder | What |
|---|---|---|
| `https://xensoft.com/` | `sites/www/` | Main page: every released app, how they're made, about, contact. `www.xensoft.com` redirects here. |
| `https://xensoft.com/privacy/` | `sites/www/privacy/` | Privacy notice for the website itself (no cookies, analytics or forms); each app keeps its own policy |
| `https://deckhand.xensoft.com/` | `sites/deckhand/` | Deckhand showcase (the first app to launch) |
| `https://deckhand.xensoft.com/privacy/` | `sites/deckhand/privacy/` | Deckhand privacy policy (App Store, AdMob consent message) |
| `https://deckhand.xensoft.com/support/` | `sites/deckhand/support/` | Deckhand support page and FAQ (App Store Support URL) |
| `https://backingup.xensoft.com/` | `sites/backingup/` | Backing Up showcase. Listed on the main page as a preview (`"soon": true`): a "Coming soon" chip and an angled "Coming soon" band over its card art and its hero screenshot; its App Store button says "Coming soon" until the listing is live. |
| `https://backingup.xensoft.com/privacy/` | `sites/backingup/privacy/` | Privacy policy (App Store, AdMob consent message, in-app link) |
| `https://backingup.xensoft.com/support/` | `sites/backingup/support/` | Support page and FAQ (App Store Support URL) |
| `https://moonbubble.xensoft.com/` | `sites/moonbubble/` | Moonbubble Lullabies showcase. Listed on the main page; its App Store button says "Coming soon" until the listing is live. No ads, so no `app-ads.txt`. |
| `https://moonbubble.xensoft.com/privacy/` | `sites/moonbubble/privacy/` | Privacy policy (App Store; the app collects no data) |
| `https://moonbubble.xensoft.com/support/` | `sites/moonbubble/support/` | Support page and FAQ (App Store Support URL) |
| `https://crterminal.xensoft.com/` | `sites/crterminal/` | CRTerminal showcase (a Mac app, not in the App Store). Listed on the main page as a preview (`"soon": true`); its button says "Coming soon for the Mac". Includes a "Coming next" section from the app repo's `docs/ROADMAP.md`. Images: icon from the cTerm repo's picked AppIcon (`gen-prompt-f36`), screens are frames the app drew itself (harness `dump`), padded to 16:10. |
| `https://crterminal.xensoft.com/privacy/` | `sites/crterminal/privacy/` | Privacy policy (the app collects nothing and makes no network connections of its own) |
| `https://crterminal.xensoft.com/support/` | `sites/crterminal/support/` | Support page and FAQ |
| `…/app-ads.txt` | `sites/www/`, `sites/<app>/` | AdMob's authorized-seller line, on every host whose app uses AdMob |
| `/shared/…` on every host | `sites/shared/` | `site.css` (the terminal theme), the Lilita One font (OFL; used for share images, not loaded by the pages), the Xensoft mark (`img/`), the 404 page |

A CloudFront Function (in `infra/site.yaml`) routes `<name>.xensoft.com/<path>` to `<name>/<path>` in the bucket,
adds `index.html` to directory URLs and redirects `/privacy` to `/privacy/`. The certificate covers
`xensoft.com` and `*.xensoft.com`, and DNS has a wildcard record, so **a new app needs no AWS changes**: add a
folder and deploy.

## Shared header and footer

Every page carries the same way back to the studio and the same footer, stamped from one template so the sites
can't drift apart:

- **Top bar.** On an app site: `[X] / [icon] App name`, where the Xensoft mark goes to `https://xensoft.com/` and
  the app's icon and name go to the app's own home. On xensoft.com and the 404 page, the bar starts with the
  Xensoft brand. On phones (≤480px) an app's name leaves the bar; the icon stays.
- **Footer.** A vim-style status line, then three columns: Xensoft (mark, one line, the support address); Apps (every app in
  `apps.json`, unreleased ones `hidden`); and this site's own links (an app's Home, Support and Privacy policy, or
  xensoft.com's Apps, Contact and Privacy). The © line runs underneath.

The pages stay plain HTML. `node stamp.mjs` rewrites what sits between `<!-- BEGIN site-mark -->` /
`<!-- END site-mark -->` and `<!-- BEGIN site-footer -->` / `<!-- END site-footer -->` in every page, from
`templates/` and `apps.json`. It also sets `hidden` on each main-page card from `apps.json`. Never hand-edit
inside the markers: change the template or `apps.json` and stamp again. `node stamp.mjs --check` changes nothing
and fails if any page is out of date, an app folder is missing from `apps.json` (or the other way round), a page
loads anything from another site, or a page misses the shared stylesheet; run it before every deploy, with
`node check-links.mjs`.

`apps.json` is the app list, in footer order: `{ "site": "<folder>", "name": "<short name>", "released": false }`.
`released` controls what visitors see (footer links, the main-page card); `unreleased` controls what `deploy.sh`
uploads. They differ while an app is in App Review: live pages, hidden card. An optional `"soon": true` on a
released app adds a "Coming soon" chip to its main-page card (stamped, like `hidden`) for an app that is listed
on the site before its App Store listing exists.

The design rules every page follows (tokens, type, components, voice) are in `DESIGN.md`.

## Skills for other projects

Sessions working in an app's repository change the website through two Claude Code skills kept in `skills/`
and linked into `~/.claude/skills/` (so every project on this machine has them):

- `xensoft-site`: any change to an existing site (privacy policy, support FAQ, screenshots, release day, the
  main page, the shared footer or styles), with the rules from `DESIGN.md` and the checks below.
- `xensoft-new-app-site`: a new app's site from its repository's facts, icon and screenshots.

On another machine, link them again:

```bash
mkdir -p ~/.claude/skills && ln -s ~/git/hub/xensoft/skills/* ~/.claude/skills/
```

Checks every change runs: `node stamp.mjs --check` (stamped regions, `apps.json`, page rules) and
`node check-links.mjs` (every page and link through the local router).

## Preview locally

```bash
node serve.mjs
```

Open http://localhost:8080 (the main page), http://deckhand.localhost:8080 (Deckhand) and
http://backingup.localhost:8080 (Backing Up; the preview shows unreleased sites too). The preview runs
the same router code as CloudFront. `node infra/test-router.mjs` checks the router.

## Site kit (sharing with other sessions)

`node bundle.mjs` builds `build/web-kit/`, published as a private claude.ai Artifact at
https://claude.ai/artifact/XpjDAA4yGwg5YNtUVn5w1R: a kit page that opens every page (with links rewritten to work inside the kit), shows every asset
with its size, lists the color tokens, and carries `src/`, an exact copy of this folder. Another session reads
the kit with the Artifact tool, fetches `src/` in one read and has the whole project; the kit page has a brief to
paste. To refresh the kit after a change, rebuild with `--url <kit link>` and republish `build/web-kit/index.html`
to the same link with root `build/web-kit` and the files in `build/web-kit/files.json`.

## One-time AWS setup (about 20 minutes)

The domain's DNS is already a Route 53 hosted zone (registrar Gandi, Route 53 name servers). As of 2026-11-01 it
has no MX records (no email yet; see "Support email" below) and one TXT record (Brave Creators verification),
which this setup leaves alone.

1. **AWS CLI.** Install AWS CLI v2 and sign in as a user that can manage CloudFormation, S3, CloudFront, ACM and
   Route 53 in the account that holds the `xensoft.com` zone (`aws configure sso` or `aws configure`). Check with
   `aws sts get-caller-identity`.
2. **Find the hosted zone ID:**
   ```bash
   aws route53 list-hosted-zones-by-name --dns-name xensoft.com --query "HostedZones[0].Id" --output text
   ```
   It prints `/hostedzone/Z…`; use the `Z…` part.
3. **Remove the old web records.** `xensoft.com`, `*.xensoft.com` (a wildcard) and possibly hosts such as
   `www` and `mail` point at `52.11.93.181`, a server that no longer answers (checked 2026-11-01). The stack
   creates the apex and wildcard records itself and fails if either exists, and an old explicit host record
   (`www`, `backingup`) would override the new wildcard. In the Route 53 console, open the zone and delete
   **every A record whose value is `52.11.93.181`**. Leave NS, SOA and TXT alone.
4. **Create the stack** (us-east-1 is required for the CloudFront certificate):
   ```bash
   aws cloudformation deploy --region us-east-1 --stack-name xensoft-sites \
     --template-file infra/site.yaml \
     --parameter-overrides DomainName=xensoft.com HostedZoneId=Z0123456789ABCDEFGHIJ
   ```
   It takes 5 to 15 minutes: the certificate validates through a DNS record the stack adds, then the
   distribution deploys.
5. **Upload the sites:**
   ```bash
   ./deploy.sh
   ```
6. **Check them:**
   ```bash
   curl -sI https://xensoft.com/ | head -1
   curl -s https://deckhand.xensoft.com/app-ads.txt
   curl -sI https://deckhand.xensoft.com/privacy | grep -i location
   ```
   You should see `HTTP/2 200`, the `google.com, pub-…` line, and a redirect to `/privacy/`.
7. **Budget alert (recommended).** In Billing → Budgets, create a $1/month cost budget with an email alert, so
   a surprise shows up early. The first two budgets are free.

## Updating

Edit files under `sites/`, run `node stamp.mjs`, preview, check with `node stamp.mjs --check`, then run
`./deploy.sh` (or `./deploy.sh --dry-run` first). It syncs
the folder (deleting removed files) and invalidates the cache. Pages refresh within minutes.

## Adding another app

1. Copy `sites/deckhand/` to `sites/<name>/` (lowercase letters, digits, hyphens), then replace the pages,
   images and icon. Keep `app-ads.txt` if the app uses AdMob. Keep the marker comments in each page's header
   and footer; `stamp.mjs` fills them.
2. Add `{ "site": "<name>", "name": "<App name>", "released": false }` to `apps.json`.
3. Add a card for it in `sites/www/index.html` (the comment above the list shows where), with its banner and
   icon in `sites/www/img/` and its own `--accent`.
4. Not launching yet? Add `<name>` to `unreleased`. The kit and the local preview still show it; `deploy.sh`
   doesn't upload it.
5. Run `node stamp.mjs` (every footer gains the app, hidden until release), then `node stamp.mjs --check`.
6. Run `./deploy.sh`. `https://<name>.xensoft.com/` works at once, with no DNS, certificate or CloudFront
   change.

Other projects can do all of this with the `xensoft-new-app-site` skill, and smaller changes with
`xensoft-site` (both in `skills/`; see "Skills for other projects").

Deckhand's images (icons, share image, screens, its card art) are generated from the Deckhand repository:
`.venv/bin/python tools/assets/web/site_images.py ~/git/hub/xensoft/sites`, run in `~/git/hub/CED`.

## Releasing an unreleased app

1. **Before App Review:** take its name out of `unreleased` and run `./deploy.sh`. Reviewers open the
   privacy and support URLs, so they must be live. The main page still hides the card.
2. **To announce it before launch (optional):** set `"released": true, "soon": true` and run `node stamp.mjs`:
   the card and footer links show, with a "Coming soon" chip on the card and an angled "Coming soon" band over its
   card art and its home page's hero screenshot (`data-soon`, stamped on the card and on the app's `<body>`).
3. **On release day:** set `"released": true` in `apps.json` (and drop `"soon"`), run `node stamp.mjs` (it
   unhides the card and every footer link, and removes the chip and the band), swap its "Coming soon" button for the App Store
   badge, and deploy again.

Backing Up is listed as coming soon (`"soon": true`), with its pages deployed. Moonbubble is released on the
site, but its home page keeps "Coming soon" until
its App Store listing exists; then swap in Apple's official badge (self-hosted under `sites/shared/img/`) and the
listing URL, and turn on its Smart App Banner.

## Where these URLs go

For Deckhand, the same fields take `https://deckhand.xensoft.com/privacy/`, `/support/` and
`https://deckhand.xensoft.com/` (the Deckhand repo's `AppStore/listing.md` has them). For Backing Up:

| Field | Value |
|---|---|
| App Store Connect → App Information → Privacy Policy URL | `https://backingup.xensoft.com/privacy/` |
| App Store Connect → version → Support URL | `https://backingup.xensoft.com/support/` |
| App Store Connect → version → Marketing URL (AdMob reads `app-ads.txt` from this host) | `https://backingup.xensoft.com/` |
| AdMob → Privacy & messaging → GDPR and US states messages → privacy policy | `https://backingup.xensoft.com/privacy/` |
| The app's Options → Privacy Policy / Support (`OptionsView.swift` `PanelLink`, STUBS.md `support-urls`) | the privacy URL and `support@westlund.us` |

## Support email

Every page, and the app's Options → Support and Report an Ad, use `support@westlund.us`. `westlund.us` already
receives mail through Google Workspace, so the only step is to make sure the address reaches you: give your
mailbox the alias `support@westlund.us` (Admin console → Directory → Users → you → Add alternate emails), then
send it a test message. To use another address, replace it in `sites/` and Backing Up's `OptionsView.swift`
(`PanelLink.supportAddress`).

`xensoft.com` itself still has no mail (no MX records); nothing depends on it.

## Cost

The cheapest setup is this stack (S3 + CloudFront + ACM + Route 53, all managed and auto-scaling) with the
distribution on CloudFront's **flat-rate Free plan**: **$0 a month, and never an overage charge**. Checked against
https://aws.amazon.com/cloudfront/pricing/ on 2026-11-23.

| | Free flat-rate plan (recommended) | Pay-as-you-go (the stack's default) |
|---|---|---|
| Monthly price | $0 | About $0.50 (the Route 53 zone; CloudFront's always-free tier covers the rest) |
| Included | 1M requests, 100 GB transfer, the Route 53 zone, WAF (5 rules), DDoS protection, 5 GB of S3 credits | 1 TB transfer, 10M requests, 2M function runs |
| A traffic spike | Never billed. The first spike up to 3× the allowance is untouched; sustained overuse (judged over 2–3 months) gets slower delivery, and email warnings come at 50/80/100% | Billed: $0.085/GB after 1 TB, $0.01 per 10,000 HTTPS requests after 10M |
| Outgrowing it | Pro plan, $15/month: 10M requests, 50 TB | Keeps billing per use |

At about 15 requests and 0.5 MB per page view, the Free plan's 1M requests are roughly 65,000 page views a
month, far more than app support sites usually see. The stack already meets the plan's rules (origin access
control, a managed cache policy, no legacy cache settings, no logging).

**Switching to the Free plan** (after "One-time AWS setup"): CloudFront console → the distribution → choose the
Free plan, and associate the `xensoft.com` hosted zone so its $0.50 is covered too. An AWS account still on the
AWS Free Tier *account plan* (new accounts' 6-month credit plan) can't use flat-rate plans until it upgrades to a
paid account; nothing changes in the cost of the rest. Without the plan the stack still costs about $0.50 a month.

Either way, add a $1/month budget alert (step 7) so a surprise shows up early.

## Removing it

Empty the bucket (including old versions: S3 console → bucket → Empty), then delete the stack:
`aws cloudformation delete-stack --region us-east-1 --stack-name xensoft-sites`. Add back an apex A record if
something else should serve `xensoft.com`.
