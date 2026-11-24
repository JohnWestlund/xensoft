# Xensoft site design rules

Every page under `sites/` follows these rules, so xensoft.com and each `<app>.xensoft.com` read as one small studio
while each app keeps its own personality. The `xensoft-site` and `xensoft-new-app-site` skills (in `skills/`) work
from this file; when a rule here and a page disagree, the rule wins, unless the change is to the rule itself.

`node stamp.mjs --check` enforces the mechanical part. The rest is on whoever edits the page.

## The frame (shared by every page; never change it per page)

- **Light theme only.** `color-scheme: light`. No dark mode, no `prefers-color-scheme` blocks.
- **One stylesheet:** `<link rel="stylesheet" href="/shared/site.css">` on every page. Page-specific CSS goes in
  one `<style>` block in that page's `<head>`, and it uses the tokens below; it never redefines a shared token.
- **Top bar** (`<header class="bar">`): the sticky sand bar. Its start is stamped (`site-mark` markers): on an app
  site the Xensoft mark, a `/`, then the app's own `.brand` (icon + short name, linking to `/`); on xensoft.com
  the Xensoft brand. After it, a `<nav class="nav" aria-label="Site">` of at most three short links (an app's
  home page: a gallery anchor, Support, Privacy; its inner pages: App or Game, Support, Privacy). Mark the current
  page with `aria-current="page"`.
- **Footer:** stamped from `templates/footer.html` (`site-footer` markers). Don't write a footer by hand.
- **404:** one page for every host, `sites/shared/404.html`.
- **Nothing from other sites.** No external scripts, stylesheets, fonts, images, iframes, embeds or analytics.
  `https://xensoft.com/privacy/` promises this. Links out (`<a href="https://…">`) are fine.
- **Every page** has `<a class="skip" href="#main">Skip to content</a>`, `<main id="main">`, a viewport meta tag,
  a canonical link to its live `https://` URL, a `<title>` of the form `Page · App` (or `App · tagline` on an
  app's home page), and a meta description.

## Tokens (`sites/shared/site.css`)

| Token | Value | Use |
|---|---|---|
| `--ink` | `#1e2a38` | Text, every outline, hard shadows, the footer band |
| `--ink-soft` | `#3a4a5c` | Body copy in cards, ledes |
| `--muted` | `#5b6878` | Meta lines, captions, eyebrows |
| `--paper` | `#fff8ec` | Cards, panels, light buttons |
| `--sand` | `#f4ead7` | Page background, the top bar |
| `--sand-deep` | `#e9dcc2` | Soft borders and dividers |
| `--yellow` | `#ffc83d` | The Xensoft mark, primary buttons, focus ring |
| `--water` / `-deep` / `-light` | `#2a86a8` / `#1f6f8c` / `#3c9dbe` | Links (`--water-deep`) |
| `--red` `--blue` `--lawn` `--go` | | Accents for small things (chips, card tops) |
| `--radius` | `18px` | Cards and panels (buttons 14px, small items 10–12px) |
| `--edge` | `2.5px solid var(--ink)` | The outline on cards, buttons, icons |
| `--lift` | `0 4px 0 var(--ink)` | The hard drop under cards and buttons |

## Type

- Headings: Lilita One (`var(--display)`, self-hosted from `/shared/fonts/`), weight 400. Body: the system font
  (`var(--body)`), 17px, line height 1.6 (16px on phones).
- One `h1` per page. Section titles are `h2`; card titles `h3` (or `h2` inside a list of cards).
- Small caps labels use `.eyebrow` (uppercase, letter-spaced, `--muted`).

## Components (use these before inventing new ones)

- **Buttons:** `.btn` (yellow, outlined, hard drop), `.btn.secondary`, `.btn.quiet` (paper). Before launch the App
  Store button is `<span class="btn stacked" aria-disabled="true">Coming soon<small>to the App Store</small></span>`;
  on release day it becomes Apple's official badge linking to the App Store listing.
- **Cards:** `.card` (paper, `--edge`, `--radius`, `--lift`). **Chips:** `.chip`.
- **Screenshots:** inside `.phone` frames (set its `aspect-ratio` to the capture's ratio), WebP, in a horizontal
  `.gallery` with `scroll-snap`, each with a `<figcaption>` (bold title, then a muted `<span>` line).
- **Long-form pages** (privacy, support): `<main id="main" class="doc">`, an `h1`, a `.meta` line ("App for iPhone
  and iPad · Effective <Month D, YYYY>"), a `.summary` card ("The short version"), then sections. Support FAQs use
  `<details class="faq">`. Settings paths use `<span class="path">Settings → More → …</span>`.

## Each app's own look (where apps may differ)

An app site may bring its own palette, drawn from the app itself, as extra custom properties in its page `<style>`
(for example Moonbubble's `--night`, `--moon`; Deckhand's navy and gold). Use them for: the hero background, the
hero's primary button color, card-top accents, the `theme-color` meta tag and the share image. Keep for every app:
ink outlines, paper cards, the hard shadows, Lilita One headings, sand page background outside the hero.

On the main page each app's card sets `style="--accent: <app color>"` (Deckhand `#0e3a5c`, Backing Up `#2a86a8`,
Moonbubble `#2a2466`); its banner (1200×630) fills the card's art.

## Images

- App site `img/`: `favicon.png` (64), `apple-touch-icon.png` (180), `icon-256.png`, `icon-512.png`, all from
  the app's real AppIcon; `og.jpg` (1200×630, the app's look, ≤100 KB); `shots/*.webp` (real captures from the
  simulator or a device, never mock-ups).
- Main page `www/img/`: `<site>-banner.jpg` (1200×630) and `<site>-icon.png` (256) for each card.
- Always set `width`/`height`, `alt=""` for decorative images, real alt text otherwise; `loading="lazy"` below
  the fold.

## Words

- Plain, short, friendly. App pages speak to the reader ("you") about the app; legal pages use "we". No hype
  words ("revolutionary", "ultimate"), no exclamation marks.
- Claims must be true of the shipping app: privacy facts come from the app's code and its App Store privacy label,
  features from the app itself. When a fact is unknown, ask; don't guess.
- Support address everywhere: `support@westlund.us`. Copyright line: `© 2026 John Westlund` (it's in the footer
  template; change it there).
- Privacy policies stay one per app (Apple 5.1.1: the policy must match that app's privacy label). Shared
  boilerplate (who we are, contact, changes) should read the same across apps.

## Layout and responsiveness

- Content width `--max` (1120px) inside `.wrap`; long-form pages 760px.
- Test at 320, 375 and 1280px: no horizontal page scroll, the top bar fits on one line (below 481px an app's
  name leaves the bar; keep nav labels short so it still fits at 320px), tap targets ≥ 40px tall.
- Respect `prefers-reduced-motion` (the shared CSS turns off button motion and smooth scrolling).
