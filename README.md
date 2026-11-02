# westlund.us sites

Static sites for the developer domain and one subdomain per app, all served by one private S3 bucket behind one
CloudFront distribution.

| URL | Folder | What |
|---|---|---|
| `https://westlund.us/` | `sites/www/` | Main page: every app, contact. `www.westlund.us` redirects here. |
| `https://backingup.westlund.us/` | `sites/backingup/` | Backing Up showcase |
| `https://backingup.westlund.us/privacy/` | `sites/backingup/privacy/` | Privacy policy (App Store, AdMob consent message, in-app link) |
| `https://backingup.westlund.us/support/` | `sites/backingup/support/` | Support page and FAQ (App Store Support URL) |
| `…/app-ads.txt` | `sites/www/`, `sites/backingup/` | AdMob's authorized-seller line, on both hosts |
| `/shared/…` on every host | `sites/shared/` | `site.css`, the Lilita One font (OFL), the 404 page |

A CloudFront Function (in `infra/site.yaml`) routes `<name>.westlund.us/<path>` to `<name>/<path>` in the bucket,
adds `index.html` to directory URLs and redirects `/privacy` to `/privacy/`. The certificate covers
`westlund.us` and `*.westlund.us`, and DNS has a wildcard record, so **a new app needs no AWS changes**: add a
folder and deploy.

## Preview locally

```bash
node web/serve.mjs
```

Open http://localhost:8080 (the main page) and http://backingup.localhost:8080 (Backing Up). The preview runs
the same router code as CloudFront. `node web/infra/test-router.mjs` checks the router.

## One-time AWS setup (about 20 minutes)

The domain's DNS is already a Route 53 hosted zone (registrar Gandi, Route 53 name servers). Email uses Google
Workspace (MX and SPF records): this setup only adds web records, so mail keeps working.

1. **AWS CLI.** Install AWS CLI v2 and sign in as a user that can manage CloudFormation, S3, CloudFront, ACM and
   Route 53 in the account that holds the `westlund.us` zone (`aws configure sso` or `aws configure`). Check with
   `aws sts get-caller-identity`.
2. **Find the hosted zone ID:**
   ```bash
   aws route53 list-hosted-zones-by-name --dns-name westlund.us --query "HostedZones[0].Id" --output text
   ```
   It prints `/hostedzone/Z…`; use the `Z…` part.
3. **Remove the old apex A record.** `westlund.us` has an A record for `52.11.93.181`, a server that no longer
   answers (checked 2026-11-01). The stack creates the apex records itself and fails if one exists. In the Route
   53 console, open the zone, select only the **A record for `westlund.us`**, and delete it. Leave NS, SOA, MX and
   TXT alone.
4. **Create the stack** (us-east-1 is required for the CloudFront certificate):
   ```bash
   aws cloudformation deploy --region us-east-1 --stack-name westlund-sites \
     --template-file web/infra/site.yaml \
     --parameter-overrides DomainName=westlund.us HostedZoneId=Z0123456789ABCDEFGHIJ
   ```
   It takes 5 to 15 minutes: the certificate validates through a DNS record the stack adds, then the
   distribution deploys.
5. **Upload the sites:**
   ```bash
   web/deploy.sh
   ```
6. **Check them:**
   ```bash
   curl -sI https://westlund.us/ | head -1
   curl -s https://backingup.westlund.us/app-ads.txt
   curl -sI https://backingup.westlund.us/privacy | grep -i location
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
3. Run `web/deploy.sh`. `https://<name>.westlund.us/` works at once, with no DNS, certificate or CloudFront
   change.

## Where these URLs go

| Field | Value |
|---|---|
| App Store Connect → App Information → Privacy Policy URL | `https://backingup.westlund.us/privacy/` |
| App Store Connect → version → Support URL | `https://backingup.westlund.us/support/` |
| App Store Connect → version → Marketing URL (AdMob reads `app-ads.txt` from this host) | `https://backingup.westlund.us/` |
| AdMob → Privacy & messaging → GDPR and US states messages → privacy policy | `https://backingup.westlund.us/privacy/` |
| The app's Options → Privacy Policy / Support (`OptionsView.swift` `PanelLink`, STUBS.md `support-urls`) | the same two URLs and `support@westlund.us` |

`support@westlund.us` appears on every page. Add it in Google Workspace as an alias of your mailbox (Admin
console → Directory → Users → you → Add alternate emails), or replace it in `sites/` before deploying.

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
`aws cloudformation delete-stack --region us-east-1 --stack-name westlund-sites`. Add back an apex A record if
something else should serve `westlund.us`.
