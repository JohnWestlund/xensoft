# xensoft.com sites

Static sites for the developer domain and one subdomain per app, all served by one private S3 bucket behind one
CloudFront distribution.

| URL | Folder | What |
|---|---|---|
| `https://xensoft.com/` | `sites/www/` | Main page: every app, contact. `www.xensoft.com` redirects here. |
| `https://backingup.xensoft.com/` | `sites/backingup/` | Backing Up showcase |
| `https://backingup.xensoft.com/privacy/` | `sites/backingup/privacy/` | Privacy policy (App Store, AdMob consent message, in-app link) |
| `https://backingup.xensoft.com/support/` | `sites/backingup/support/` | Support page and FAQ (App Store Support URL) |
| `…/app-ads.txt` | `sites/www/`, `sites/backingup/` | AdMob's authorized-seller line, on both hosts |
| `/shared/…` on every host | `sites/shared/` | `site.css`, the Lilita One font (OFL), the 404 page |

A CloudFront Function (in `infra/site.yaml`) routes `<name>.xensoft.com/<path>` to `<name>/<path>` in the bucket,
adds `index.html` to directory URLs and redirects `/privacy` to `/privacy/`. The certificate covers
`xensoft.com` and `*.xensoft.com`, and DNS has a wildcard record, so **a new app needs no AWS changes**: add a
folder and deploy.

## Preview locally

```bash
node web/serve.mjs
```

Open http://localhost:8080 (the main page) and http://backingup.localhost:8080 (Backing Up). The preview runs
the same router code as CloudFront. `node web/infra/test-router.mjs` checks the router.

## Site kit (sharing with other sessions)

`node web/bundle.mjs` builds `build/web-kit/`, published as a private claude.ai Artifact at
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
     --template-file web/infra/site.yaml \
     --parameter-overrides DomainName=xensoft.com HostedZoneId=Z0123456789ABCDEFGHIJ
   ```
   It takes 5 to 15 minutes: the certificate validates through a DNS record the stack adds, then the
   distribution deploys.
5. **Upload the sites:**
   ```bash
   web/deploy.sh
   ```
6. **Check them:**
   ```bash
   curl -sI https://xensoft.com/ | head -1
   curl -s https://backingup.xensoft.com/app-ads.txt
   curl -sI https://backingup.xensoft.com/privacy | grep -i location
   ```
   You should see `HTTP/2 200`, the `google.com, pub-…` line, and a redirect to `/privacy/`.
7. **Budget alert (recommended).** In Billing → Budgets, create a $2/month cost budget with an email alert, so
   a surprise shows up early. The first two budgets are free.

## Updating

Edit files under `web/sites/`, preview, then run `web/deploy.sh` (or `web/deploy.sh --dry-run` first). It syncs
the folder (deleting removed files) and invalidates the cache. Pages refresh within minutes.

## Adding another app

1. Copy `sites/backingup/` to `sites/<name>/` (lowercase letters, digits, hyphens), then replace the pages,
   images and icon. Keep `app-ads.txt` if the app uses AdMob.
2. Add a card for it in `sites/www/index.html` (the comment above the list shows where).
3. Run `web/deploy.sh`. `https://<name>.xensoft.com/` works at once, with no DNS, certificate or CloudFront
   change.

## Where these URLs go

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
send it a test message. To use another address, replace it in `web/sites/` and `OptionsView.swift`
(`PanelLink.supportAddress`).

`xensoft.com` itself still has no mail (no MX records); nothing depends on it.

## Cost

Pay-as-you-go, at this site's size (a few MB, low traffic):

| Service | Cost |
|---|---|
| Route 53 hosted zone | $0.50/month (you already pay this). Alias queries to CloudFront are free. |
| CloudFront | $0 within the always-free tier: 1 TB transfer, 10 million requests and 2 million function runs a month |
| S3 | A few cents a year (a few MB stored; CloudFront caches the reads) |
| ACM certificate | Free |

Expect **about $0.50 a month in total**, the zone you already have. CloudFront's flat-rate **Free plan** (launched
November 2025) would also cover the hosted zone, but it caps requests (about 1 million a month) and not every
feature is supported. Pay-as-you-go is simpler and already nearly free; compare at
https://aws.amazon.com/cloudfront/pricing/ before switching.

## Removing it

Empty the bucket (including old versions: S3 console → bucket → Empty), then delete the stack:
`aws cloudformation delete-stack --region us-east-1 --stack-name xensoft-sites`. Add back an apex A record if
something else should serve `xensoft.com`.
