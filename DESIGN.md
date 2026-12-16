# Xensoft site design rules

Every page under `sites/` follows these rules, so xensoft.com and each `<app>.xensoft.com` read as one small studio
while each app keeps its own personality. The `xensoft-site` and `xensoft-new-app-site` skills (in `skills/`) work
from this file; when a rule here and a page disagree, the rule wins, unless the change is to the rule itself.

`node stamp.mjs --check` enforces the mechanical part. The rest is on whoever edits the page.

## The frame (shared by every page; never change it per page)

- **Dark terminal theme only.** `color-scheme: dark`. No light mode, no `prefers-color-scheme` blocks.
- **One stylesheet:** `<link rel="stylesheet" href="/shared/site.css">` on every page. Page-specific CSS goes in
  one `<style>` block in that page's `<head>`, and it uses the tokens below; it never redefines a shared token (an app sets its per-site tokens through
  `<body data-app="<site>">`, below).
- **Top bar** (`<header class="bar">`): the sticky tmux-style tab bar (`--term-hi`, an `--accent` line under it).
  Its start is stamped (`site-mark` markers): on an app
  site the Xensoft mark, a `/`, then the app's own `.brand` (icon + short name, linking to `/`); on xensoft.com
  the Xensoft brand. After it, a `<nav class="nav" aria-label="Site">` of at most three short links (an app's
  home page: a gallery anchor, Support, Privacy; its inner pages: App or Game, Support, Privacy). Mark the current
  page with `aria-current="page"`; it shows as the highlighted tab. The CSS numbers the tabs `1:` `2:` `3:` above 640px.
- **Footer:** stamped from `templates/footer.html` (`site-footer` markers). Don't write a footer by hand. It opens
  with an `aria-hidden` vim status line (`NORMAL`, the site's path from `--here`).
- **404:** one page for every host, `sites/shared/404.html`.
- **Nothing from other sites.** No external scripts, stylesheets, fonts, images, iframes, embeds or analytics.
  `https://xensoft.com/privacy/` promises this. Links out (`<a href="https://…">`) are fine.
- **Every page** has `<a class="skip" href="#main">Skip to content</a>`, `<main id="main">`, a viewport meta tag,
  a canonical link to its live `https://` URL, a `<title>` of the form `Page · App` (or `App · tagline` on an
  app's home page), and a meta description.

## The look: a terminal, but graphical

Every site is a dark terminal desktop: cards are terminal windows (title bar, traffic-light dots), the top bar is a
tmux tab bar, the footer opens with a vim status line, and prompts, comments and a blinking block cursor decorate
the text. It stays rich, not a text dump: glow in each app's color, faint scanlines in heroes, hard black drop
shadows, real app art. Decoration never carries meaning, and it never adds words to the page's copy:

- Decorative words (a fake command like `$ open deckhand`) go in an element with `aria-hidden="true"` (`.cmd`) or in
  CSS `content`, written twice: `content: "$ "; content: "$ " / "";` (the second form hides it from screen
  readers; older browsers keep the first).
- The cursor blinks only when motion is allowed (`prefers-reduced-motion` turns it off).

## Tokens (`sites/shared/site.css`)

Dark only: `color-scheme: dark`, no light theme and no `prefers-color-scheme` blocks.

| Token | Value | Use |
|---|---|---|
| `--bg` | `#0a0e14` | Page background (a dot grid and vignette over it) |
| `--bg-2` | `#0d121a` | Bands: the gallery, the footer |
| `--term` | `#111823` | Window bodies: cards, panels, FAQ items, secondary buttons |
| `--term-hi` | `#1a2331` | Title bars, the top bar, chips, `.path`, table heads |
| `--line` / `--line-hi` | `#2b3748` / `#3e4c62` | Hairlines and dividers / window edges |
| `--fg` | `#e6edf3` | Text and headings |
| `--fg-soft` | `#c3cfdb` | Ledes, card copy, long-form body |
| `--muted` | `#93a1b3` | Meta lines, captions, eyebrows, window titles (≥ 6:1 on every surface) |
| `--yellow` | `#ffc83d` | The Xensoft mark, the studio's accent, the focus ring |
| `--red` `--green` `--blue` `--cyan` `--magenta` `--orange` | `#ff7b72` `#7ee787` `#79c0ff` `#56d4dd` `#d2a8ff` `#ffa657` | ANSI accents for small things: comment marks (`#` in green), `[ OK ]`, icons, errors |
| `--accent` | per site | The prompt `$`, primary buttons, the active tab, the cursor, glow. `--yellow` on xensoft.com |
| `--on-accent` | `#0a0e14` | Text on `--accent` |
| `--link` | per site | Links (`--blue` on xensoft.com) |
| `--tint` | per site | The hero's deep background color |
| `--glow` | `--accent` at 32% | Soft glow around buttons, phones, icons, headings |
| `--radius` | `10px` | Windows (buttons 6px, FAQ items and tables 8px, chips 4px) |
| `--edge` | `1.5px solid var(--line-hi)` | The window edge |
| `--lift` | `6px 6px 0 #000` | The hard black drop under windows (buttons: `4px 4px 0`) |
| `--scan` | a 3px repeating line | Scanlines, layered into hero and band backgrounds only (never over body text) |

## Type

- Monospace everywhere, from the system only: `--mono` (`ui-monospace, "SF Mono", Menlo, Consolas, …`); `--display`
  and `--body` both point at it. No web fonts on the pages (Lilita One stays in `/shared/fonts/` for share images).
- Body 16px, line height 1.7 (15px on phones). Headings weight 800, tight letter-spacing; the hero `h1` takes the
  app's `--accent` with a hard black offset and a glow.
- One `h1` per page. Section titles are `h2`; card titles `h3` (or `h2` inside a list of cards).
- Prompts the CSS adds: section `h2`s get `$ `; long-form `h1`/`h2`/`h3` get `# `/`## `/`### `; feature card
  titles `## `; `.eyebrow` reads as a shell comment (`# `, uppercase, `--muted`); `.meta` gets `// `.

## Components (use these before inventing new ones)

- **Windows:** `.card` is a terminal window: `--term` body, `--edge`, `--radius`, `--lift`, and a 30px title bar
  (`::before`) with the three dots. `data-title="~/apps/deckhand"` on the card writes a title in the bar.
  `--pad` is the body padding (the bar spans it; set `--pad: 0px` for a card whose art runs edge to edge).
  A long page's `.summary` is a window titled `summary.txt`.
- **Buttons:** `.btn` is a keycap (`--accent`, black border, hard drop, glow). `.btn.secondary` and `.btn.quiet` are
  outlined in `--accent` and bracketed by CSS: `[ See the apps ]`. Before launch the App Store button is
  `<span class="btn stacked" aria-disabled="true">Coming soon<small>to the App Store</small></span>`, drawn as a
  dashed "pending" job; on release day it becomes Apple's official badge linking to the App Store listing.
- **Coming soon band:** an app marked `"soon": true` in `apps.json` gets an angled strip of yellow-and-black
  caution tape reading COMING SOON across the top-right corner of its main-page card art and its home page's hero
  screenshot. `stamp.mjs` adds `data-soon` to the card and the app's `<body>`; the style lives in `site.css`. Never
  add or remove `data-soon` by hand.
- **Collects no data badge:** an app with `"collectsNoData": true` in `apps.json` gets a big green
  `[ OK ] Collects no data` panel, linked to its privacy policy: in its home page's hero (the `no-data` stamped
  region, between the intro and the buttons) and as the top line of its main-page card. Set the flag only when the
  app's privacy policy says it collects nothing (no ads SDK, analytics or crash reporting of its own). Never make a
  blanket "no data" claim for all apps on studio pages: apps with ads collect data through the ad SDK.
- **Chips:** `.chip` (`--term-hi`, hairline). **Stats:** `.stats` (dark boxes outlined in the accent).
- **Fake command line:** `<p class="cmd" aria-hidden="true">` above a hero or the main page's intro, with spans
  `.ps1` (green user@host), `.cwd` (blue path), `.run` (the command), `.err` (red error line, the 404).
- **Screenshots:** inside `.phone` frames (near-black bezel, accent glow; set its `aspect-ratio` to the capture's
  ratio), WebP, in a horizontal `.gallery` with `scroll-snap`, each with a `<figcaption>` (bold title after a `> `
  prompt, then a muted `<span>` line).
- **App home pages** share `.hero` (scanlines over `--tint`; each page layers its own art: Deckhand's hex lattice,
  Moonbubble's stars, Backing Up's lane dashes), `.cta`, `.stats`, `.features` (windows titled
  `feature_01.md`…, each `--c` color tinting its title and bar line), `.gallery-band`, `.fair` (a window of
  `[ OK ]` lines) and `.notice`, all in `site.css`.
- **Long-form pages** (privacy, support): `<main id="main" class="doc">` (a man page), an `h1`, a `.meta` line ("App
  for iPhone and iPad · Effective <Month D, YYYY>"), a `.summary` window ("The short version"), then sections.
  Support FAQs use `<details class="faq">` (a `▸` that turns when open). Settings paths use
  `<span class="path">Settings → More → …</span>` (inline code in the accent).

## Each app's own look (where apps may differ)

Each app keeps its identity through its accent, mapped into the terminal: it is that app's prompt color. Every page
of an app site has `<body data-app="<site>">`, and `site.css` sets the app's terminal colors there, so its support
and privacy pages match the home page:

| App | `--accent` (prompt, buttons) | `--link` | `--tint` (hero) | `theme-color` |
|---|---|---|---|---|
| Deckhand | `#e8b44a` gold | `#7cc4ea` | `#0e3a5c` navy | `#0e3a5c` |
| Backing Up | `#5cc8ee` water | `#8fdcf5` | `#1f6f8c` | `#2a86a8` |
| Moonbubble | `#ffd27a` moon gold | `#c9b8ff` lilac | `#2a2466` night indigo | `#1d1a4f` |
| Tide Clock | `#e8955a` copper | `#6fd3c4` sea green | `#3a2213` dark copper | `#3a2213` |

xensoft.com's pages and the 404 use `theme-color` `#1a2331` (the top bar). A new app adds its own `body[data-app="<site>"]` line to `site.css` (accent ≥ 4.5:1 against `--term` and with
`--on-accent` on it; link ≥ 4.5:1 on `--bg`). Its home page `<style>` may add more of the app's own colors as
custom properties (lightened for the dark background) for the hero art and the six feature colors (`--c`). Keep
for every app: the window chrome, the hard black shadows, monospace type, the dark page outside the hero, and hero
text on a dark enough tint (body text ≥ 4.5:1).

On the main page each app's card sets `style="--accent: <app's deep color>; --hi: <app's accent>"` and
`data-title="~/apps/<site>"` (Deckhand `#0e3a5c` / `#e8b44a`, Backing Up `#2a86a8` / `#5cc8ee`, Moonbubble
`#2a2466` / `#ffd27a`); `--accent` fills behind the banner (1200×630) and `--hi` colors the name, links, button and
glow.

## Images

- App site `img/`: `favicon.png` (64), `apple-touch-icon.png` (180), `icon-256.png`, `icon-512.png`, all from
  the app's real AppIcon; `og.jpg` (1200×630, the app's look, ≤100 KB); `shots/*.webp` (real captures from the
  simulator or a device, never mock-ups).
- Main page `www/img/`: `<site>-banner.jpg` (1200×630) and `<site>-icon.png` (256) for each card.
- Always set `width`/`height`, `alt=""` for decorative images, real alt text otherwise; `loading="lazy"` below
  the fold.

## Words

- John's voice: clear, direct and friendly, without padding. Say what something does and, when it helps, why, in
  one short sentence ("Ads help pay for it, so I kept them away from the game itself").
- The main page's intro, titles and descriptions are more formal: what Xensoft publishes, in the third person
  ("Xensoft publishes apps and games for iPhone and iPad, and software for the Mac"). It covers all
  of the work, not only the iPhone and iPad apps.
- First person singular in the About section and on support pages ("I design, build and support…", "Email me."),
  "you" for the reader, "we" only in the legal pages (privacy policies).
- Concrete over clever: "Ads never interrupt", not "Fair about ads"; "I make apps and games for iPhone and iPad",
  not a slogan. No puns, taglines, hype words ("revolutionary", "ultimate", "made with care", "no clutter") or
  exclamation marks. The one exception is the 404 page, which can joke, as long as the joke stays in the terminal
  theme (a fake shell session, `No such file or directory`).
- Claims must be true of the shipping app: privacy facts come from the app's code and its App Store privacy label,
  features from the app itself. When a fact is unknown, ask; don't guess.
- Support address everywhere: `support@westlund.us`. Copyright line: `© 2026 John Westlund` (it's in the footer
  template; change it there).
- Privacy policies stay one per app (Apple 5.1.1: the policy must match that app's privacy label). Shared
  boilerplate (who we are, contact, changes) should read the same across apps.

## Layout and responsiveness

- Content width `--max` (1120px) inside `.wrap`; long-form pages 800px.
- Test at 320, 375 and 1280px: no horizontal page scroll, the top bar fits on one line (below 481px an app's
  name leaves the bar; keep nav labels short so it still fits at 320px), tap targets ≥ 40px tall.
- Respect `prefers-reduced-motion` (the shared CSS turns off button motion, the blinking cursor and smooth
  scrolling).
- Contrast: body text and links at least WCAG AA (4.5:1) on the surface they sit on; check hero text against the
  lightest part of the hero's gradient. Focus stays visible (`--yellow` ring).
