// The setup page: a simulated clock for the preview (the clock's own code,
// core.wasm), NOAA's stations (from this site's files, stations.js), and Web Serial for the real clock. Both
// clocks speak the same USB protocol (link.js), so every change goes to the
// preview first (which checks it exactly as the clock will) and then to the
// clock when one is connected. The clock bar on top counts what the clock
// has that it hasn't saved, and undoes or saves it.
import { loadCore } from "./core.js";
import { Link, SerialTransport, SimTransport, SEEED_VID, olderVersion, parseSettings } from "./link.js";
import { FlashError, SamBA, SerialIO, flash, parseUf2 } from "./samba.js";
import { showBrowserBanner } from "./browser.js";
import { Almanac } from "./almanac.js";
import { openCalendar, shortDate } from "./calendar.js";
import { Stations } from "./stations.js";
import { build, crc32, info as packInfo, search, SITE } from "./pack.js";
import { validate } from "./validate.js";
import { buildPlate, drawPanel, fitCanvas } from "./panel.js";
import { landPath } from "./land.js";
import { offerZone } from "./zone.js";
import { Cards } from "./cards.js";
import { packForInfo } from "./follow.js";
import { SCREEN_TOKENS, ZONE_TZ, atLocalMinute, changes, clockText, countKeys, decodeLink, decodeStation, encodeLink, localMinute,
  parseInfo, revertChange, zoneOffsetMin } from "./setup-model.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
};
/** On screen, and not under the bar. */
const inView = (e) => {
  const r = e.getBoundingClientRect(), bar = $("cbar").getBoundingClientRect();
  const top = bar.top < innerHeight / 2 ? bar.bottom : 57, bottom = bar.top < innerHeight / 2 ? innerHeight : bar.top;
  return r.height > 0 && r.top >= top && r.bottom <= bottom;
};
/**
 * A message where it belongs, and a result or an error in the clock bar too when that place is
 * out of sight (the settings' own place is at the end of a long form, so always).
 */
const say = (id, text, kind = "", loud = false) => {
  const s = $(id);
  s.textContent = text;
  s.className = `msg${kind ? ` ${kind}` : ""}`;
  if (text && (loud || (kind && (id === "cfg-status" || !inView(s))))) tell(text, kind);
  else if (id === "cfg-status") tell("");
};

// ---- the clock bar's message: a live region that is always in sight -----------------------
let tellTimer = 0;
function tell(text, kind = "", { link = "" } = {}) {
  clearTimeout(tellTimer);
  const box = $("cb-msg");
  box.className = `cb-msg${text ? " on" : ""}${kind ? ` ${kind}` : ""}`;
  $("cb-msg-text").textContent = text;
  $("cb-copy-out").hidden = !link;
  if (link) $("cb-link").value = link;
  // a result goes by itself; an error stays until the next message or until it's closed
  if (text && kind !== "bad" && !link) tellTimer = setTimeout(hideTell, 10000);
}
function hideTell() {
  const box = $("cb-msg");
  if (box.matches(":hover") || box.contains(document.activeElement)) { tellTimer = setTimeout(hideTell, 3000); return; }
  tell("");
}
$("cb-msg-x").addEventListener("click", () => tell(""));
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

let core, sim, clock = null, transport = null, cards = null;
// the firmware this page goes with (filled in by web/sync-site.sh or web/serve.mjs)
const fwMeta = document.querySelector('meta[name="tide-firmware"]');
const siteFw = fwMeta && !fwMeta.content.startsWith("@@") ? { version: fwMeta.content, file: fwMeta.dataset.file } : null;
// a connected clock whose firmware is older than siteFw: shown, but nothing is sent to it
let stale = null;
let updating = false;
// the stations: this site's files, in a folder named for their contents (web/sync-site.sh), or NOAA itself
const noaa = new Stations(document.querySelector('meta[name="tide-stations"]')?.content ?? "");
let built = null;            // the station file for what's chosen: {blob, info, check, key, sent, opened, tried}
let previewName = "";
let previewPack = null;      // {blob, info, key, assumed, note} on the preview now; null: the sample
let samplePack = null;       // the preview's own station until another: Roche Harbor with Spieden Channel
let sampleBlob = null;

// ---- the preview ----------------------------------------------------------------

const canvas = buildPlate($("dev"), "The clock's LED panel");
// the preview's time: real time ("now"), or a minute of today chosen on the slider, running on from there
// of another day (date: {y, month, day})
const view = { simMs: 1000, utc0: 0, lastReal: 0, lastGpsSec: 0, now: true, date: null };

const zoneTz = () => ZONE_TZ[settingsNow.zone] || "America/Los_Angeles";
const previewUtc = () => Math.floor(view.utc0 + view.simMs / 1000);

function resetTime() {
  view.utc0 = Date.now() / 1000 - view.simMs / 1000;
}

/** The preview at a minute of today, or of the date picked (in the clock's zone); null: back to now. */
function setDay(minute) {
  if (minute == null) {
    view.now = true;
    view.date = null;
    resetTime();
  } else {
    view.now = false;
    // (22:00 UTC is in the same day in every zone the clock has)
    const onDay = view.date ? Date.UTC(view.date.y, view.date.month - 1, view.date.day, 22) / 1000 : Date.now() / 1000;
    const t = atLocalMinute(onDay, zoneTz(), minute);
    view.utc0 = t - view.simMs / 1000;
  }
  $("pv-now").setAttribute("aria-pressed", String(view.now));
  $("pv-day").value = String(Math.min(1435, Math.floor(localMinute(previewUtc(), zoneTz()) / 5) * 5));
  lastReadout = "";
  showDate();
  cards?.drawAll(previewUtc());
}

/** Another day on the preview is said on it, at every size, and that the clock isn't on it. */
function showDate() {
  const on = view.date ? shortDate(view.date) : "";
  $("pv-station").textContent = `Preview: ${on ? `${on} · ` : ""}${previewName}`;
  $("pv-title").textContent = on ? `Preview: ${on}` : "Preview";
  $("pv-other").hidden = !on;
  $("pv-other").textContent = on ? `Showing ${on}.${clock ? " The clock itself still shows today." : ""}` : "";
}

/** The years the preview can show: its station's, and no further than the clock believes a GPS date. */
const LAST_DATE = 2079;                        // GPS_LAST_YEAR (config/device_config.h)
const DEFAULT_YEARS = [2026, 2040];            // the firmware's own tables, for its default station
function previewYears() {
  const [a, b] = previewPack ? previewPack.info?.years ?? DEFAULT_YEARS : samplePack?.years ?? DEFAULT_YEARS;
  return [a, Math.min(b, LAST_DATE)];
}

let almanac = null;
/** A month's events at the previewed station, from its own copy of the clock's code. */
async function eventsOf(y, month) {
  almanac ??= await Almanac.create();
  const own = !!previewPack && !previewPack.info;       // the default station: Roche Harbor, which the sample has too
  const blob = previewPack?.blob ?? sampleBlob;
  almanac.station(`${crc32(blob)}${own ? " no current" : ""}`, blob, { current: !own });
  return almanac.month(y, month, zoneTz());
}
$("pv-date").addEventListener("click", () => {
  const tz = zoneTz(), p = new Date((Date.now() / 1000 + zoneOffsetMin(Date.now() / 1000, tz) * 60) * 1000);
  const today = { y: p.getUTCFullYear(), month: p.getUTCMonth() + 1, day: p.getUTCDate() };
  const minute = localMinute(previewUtc(), tz);
  openCalendar({
    chosen: view.date, today, years: previewYears(), why: "This station's predictions here", back: $("pv-date"), events: eventsOf,
    hasCurrent: previewPack ? !!previewPack.info?.current : !!samplePack?.current,
    time: (t) => clockText(localMinute(t, tz), settingsNow.clock === "24"),
    pick: (d) => {
      movedForNight = false;
      if (d.y === today.y && d.month === today.month && d.day === today.day) { setDay(null); return; }
      view.date = d;
      setDay(minute);
    },
  });
});

/** The night window in hours and whether this minute is in it; null with night dimming off. */
function nightAt(minute) {
  const m = /^(\d+)-(\d+)$/.exec(settingsNow.night || "");
  if (!m) return null;
  const from = +m[1], to = +m[2], h = Math.floor(minute / 60);
  return { from, to, on: from < to ? h >= from && h < to : h >= from || h < to };
}

/** Night dimming changed: the preview goes to an hour when it shows, and back to now when it's off. */
let movedForNight = false;
function showNight() {
  const night = nightAt(localMinute(previewUtc(), zoneTz()));
  if (!night) { if (movedForNight && !view.now) setDay(null); movedForNight = false; return; }
  if (night.on) return;
  const hours = (night.to - night.from + 24) % 24;
  setDay((night.from * 60 + Math.min(60, hours * 30)) % 1440);     // past the minute it takes to fade
  movedForNight = true;
}

function frame(now) {
  if (!document.hidden) {
    const dt = view.lastReal ? Math.min(250, now - view.lastReal) : 0;
    view.lastReal = now;
    view.simMs += dt;
    const utc = previewUtc();
    if (utc !== view.lastGpsSec) {
      core.clock.gps(utc, view.simMs);
      view.lastGpsSec = utc;
    }
    const fb = core.clock.render(view.simMs, now);
    drawPanel(canvas, fb, core.clock.brightness());
    paintReadout(utc);
  }
  if (reduceMotion) setTimeout(() => requestAnimationFrame(frame), 1000);
  else requestAnimationFrame(frame);
}

let lastReadout = "";
function paintReadout(utc) {
  const ma = core.clock.ma();
  const mode = core.clock.mode();
  const zone = settingsNow.zone || "PT";
  const tz = zoneTz();
  const minute = localMinute(utc, tz);
  const day = new Date(utc * 1000).toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric",
    ...(view.date ? { year: "numeric" } : {}) });
  const dimmed = !!nightAt(minute)?.on && +settingsNow.night_pct < +settingsNow.brightness;
  const key = `${day}|${minute}|${Math.round(ma / 10)}|${mode}|${settingsNow.clock}|${dimmed && settingsNow.night_pct}`;
  if (key === lastReadout) return;
  lastReadout = key;
  const when = `${day} · ${clockText(minute, settingsNow.clock === "24")} ${zone}`;
  $("pv-time").textContent = when;
  $("pv-dim").textContent = `Night: dimmed to ${settingsNow.night_pct} %`;
  $("pv-dim").hidden = !dimmed;
  const slider = $("pv-day");
  if (document.activeElement !== slider || view.now) slider.value = String(Math.min(1435, Math.floor(minute / 5) * 5));
  slider.setAttribute("aria-valuetext", when);
  // the whole clock, from the firmware's estimate: measured, 0.11 A with the LEDs dark and 0.5 to 0.6 of the estimate
  $("pv-power").textContent = `The clock would draw about ${((0.113 + 0.0006 * ma) * 5.2).toFixed(1)} W`;
  for (const b of $("pv-screens").querySelectorAll("button")) b.setAttribute("aria-pressed", String(+b.dataset.mode === mode));
}

new ResizeObserver(() => fitCanvas(canvas)).observe(canvas);

// Where the preview is (the page's CSS has the same widths): its own column, a box in the corner, or full width.
const PREVIEW_AT = { corner: matchMedia("(min-width: 441px) and (max-width: 880px)"), full: matchMedia("(max-width: 440px)") };
{
  const box = $("preview"), button = $("pv-fold");
  const fold = (on) => {
    box.classList.toggle("folded", on);
    button.setAttribute("aria-expanded", String(!on));
    button.textContent = on ? "Show preview" : "Hide preview";
    try { if (on) sessionStorage.setItem("preview", "folded"); else sessionStorage.removeItem("preview"); } catch { /* not kept */ }
  };
  let kept = false;
  try { kept = sessionStorage.getItem("preview") === "folded"; } catch { /* no storage */ }
  fold(kept);
  button.addEventListener("click", () => { fold(!box.classList.contains("folded")); measure(); });
  // how much of the window it takes, for the space under the last setting and for where a focused control stops
  const measure = () => {
    const root = document.documentElement.style;
    root.setProperty("--pv-box", PREVIEW_AT.corner.matches ? `${box.offsetHeight}px` : "0px");
    root.setProperty("--dev-h", PREVIEW_AT.full.matches ? `${$("dev").offsetHeight}px` : "0px");
  };
  const ro = new ResizeObserver(measure);
  ro.observe(box);
  ro.observe($("dev"));
  for (const m of Object.values(PREVIEW_AT)) m.addEventListener("change", measure);
}

/** A control the keyboard reaches is never left under the bars or the preview. */
document.addEventListener("focusin", (e) => {
  const at = e.target;
  if (!at.matches(":focus-visible") || at.closest("#cbar, .bar, #preview, dialog, .skip")) return;
  const clear = () => {
    if (document.activeElement !== at) return;
    const r = (at.closest(".pic, .segr label, .switch, .check, .filebtn") || at).getBoundingClientRect();
    const bar = $("cbar").getBoundingClientRect(), low = bar.top > innerHeight / 2;
    const top = PREVIEW_AT.full.matches ? $("dev").getBoundingClientRect().bottom : low ? 57 : bar.bottom;
    let bottom = low ? bar.top : innerHeight;
    const p = $("preview").getBoundingClientRect();
    if (PREVIEW_AT.corner.matches && r.right > p.left && r.left < p.right) bottom = p.top;
    const by = r.top < top + 8 ? r.top - top - 12 : r.bottom > bottom - 8 ? Math.min(r.bottom - bottom + 12, r.top - top - 12) : 0;
    if (by) scrollBy({ top: by, behavior: "instant" });
  };
  setTimeout(clear, 0);
  // and once more if the browser was still gliding to it
  const again = () => { clearTimeout(stop); clear(); };
  const stop = setTimeout(() => removeEventListener("scrollend", again), 1200);
  addEventListener("scrollend", again, { once: true });
});

/**
 * The preview to a screen. Its time is the last frame's: the clock counts how long a screen has
 * been up from it, and a time after the next frame's (performance.now() can be) reads as a
 * screen up for 49 days, so the rotation would move straight on.
 */
const showScreen = (mode) => core.clock.show(mode, view.lastReal || performance.now());

$("pv-screens").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b || b.disabled) return;
  showScreen(+b.dataset.mode);
  showOnClock(SCREEN_MODES[+b.dataset.mode]);
});
$("pv-day").addEventListener("input", (e) => { movedForNight = false; setDay(+e.target.value); });
$("pv-now").addEventListener("click", () => { movedForNight = false; setDay(null); });

// the clock's one button: a press, or a hold for the menu
{
  const btn = $("pv-button");
  let down = false;
  const set = (on) => {
    if (on === down) return;
    down = on;
    if (on) btn.dataset.down = ""; else delete btn.dataset.down;
  };
  const tick = () => { core.clock.button(down, performance.now()); requestAnimationFrame(tick); };
  btn.addEventListener("pointerdown", (e) => { btn.setPointerCapture(e.pointerId); set(true); });
  btn.addEventListener("pointerup", () => set(false));
  btn.addEventListener("pointercancel", () => set(false));
  btn.addEventListener("keydown", (e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); set(true); } });
  btn.addEventListener("keyup", (e) => { if (e.key === " " || e.key === "Enter") set(false); });
  btn.addEventListener("blur", () => set(false));
  btn.startTick = tick;
}

// The preview's screens, as the clock numbers them (current: firmware 1.7).
const SCREEN_MODES = ["graph", "level", "event", "clock", "current"];

// After a change, the preview shows the screen it affects, so it's seen at work.
const AFFECTS = {
  graph: ["graph"], past: ["graph"], flow: ["graph"], partial: ["graph"], slack: ["graph", "event"],
  sun: ["graph"], moon: ["graph"], lat: ["graph"], lon: ["graph"], min_ft: ["graph", "level"], max_ft: ["graph", "level"],
  time: ["clock"], phase: ["clock"], clock: ["clock"], zone: ["clock", "graph"],
  mark: ["graph"],
};
function showChange(change, before) {
  const on = new Set((settingsNow.screens || "").split(","));
  let want = [];
  if (change.screens !== undefined) {
    const had = new Set((before.screens || "").split(","));
    want = [...on].filter((v) => !had.has(v));          // a screen just turned on
  } else {
    for (const k of Object.keys(change)) want.push(...(AFFECTS[k] || []));
  }
  const target = want.find((v) => on.has(v));
  if (target && core.clock.mode() !== SCREEN_MODES.indexOf(target)) showScreen(SCREEN_MODES.indexOf(target));
  return target ?? null;
}

/**
 * The connected clock turns to the same screen (SHOW: for 20 s, changing no setting). Only while
 * someone is changing things: at most one every few seconds, the last one asked for, and never
 * waiting in line behind what's being set. A screen it can't show now is no matter.
 */
const SHOW_EVERY_MS = 3000;
let showWant = null, showTimer = 0, shownAt = -SHOW_EVERY_MS;
function showOnClock(screen) {
  if (!clock || !screen) return;
  showWant = screen;
  if (!showTimer) showTimer = setTimeout(sendShow, Math.max(0, shownAt + SHOW_EVERY_MS - performance.now()));
}
function sendShow() {
  showTimer = 0;
  if (!clock || saving || making || updating) { showWant = null; return; }
  if (!clock.idle) { showTimer = setTimeout(sendShow, 150); return; }
  const screen = showWant;
  showWant = null;
  shownAt = performance.now();
  clock.show(screen).catch(() => { /* it's off, has no current station, or the clock's menu is open */ });
}

// The preview's screen buttons follow the Screens setting: a screen that's off is
// greyed out, as the clock's button skips it.
function showScreenButtons(on) {
  for (const b of $("pv-screens").querySelectorAll("button")) {
    const name = SCREEN_MODES[+b.dataset.mode];
    const off = !on.has(name);
    b.disabled = off;
    b.title = off ? "Off in Display → Screens" : "";
  }
}

function setPreviewName(inf, note = "") {
  previewName = inf ? `${inf.tide.name}${inf.current ? ` · ${inf.current.name}` : " · no current station"}` : "Roche Harbor (default) · no current station";
  showDate();
  $("pv-note").textContent = note;
  $("pv-note").hidden = !note;
  drawCardNotes();
}

/** Puts a station file on the preview (and the cards), or the firmware's default one (Roche Harbor) for null. */
async function previewStation(blob) {
  if (blob) await sim.push(blob, crc32(blob));
  else await sim.clear();
  cards?.station(blob, blob ? crc32(blob) : 0);
  // a date this station has no predictions for: back to now
  if (view.date && (view.date.y < previewYears()[0] || view.date.y > previewYears()[1])) setDay(null);
  cards?.drawAll(previewUtc());
}

// ---- settings ---------------------------------------------------------------------

let settingsNow = {};        // the preview's settings, as GET gives them
let defaults = {};           // a new clock's settings

const ZONES = [["PT", "Pacific"], ["MT", "Mountain"], ["AZ", "Arizona"], ["CT", "Central"], ["ET", "Eastern"],
  ["AKT", "Alaska"], ["HT", "Hawaii"], ["UTC", "UTC"]];
// the same names as the clock's FLOW STYLE menu (core/menu.c), with what each looks like
const FLOWS = [
  ["full", "Full", "Pulses up on the flood, down on the ebb"],
  ["subtle", "Subtle", "One faint pulse"],
  ["shade", "Shade", "Brighter in a stronger current"],
  ["hues", "Hues", "Cyan on the flood, rose on the ebb"],
  ["bottom", "Bottom", "The bottom LEDs beat with the current"],
  ["slowbottom", "Slow bottom", "The same, slower"],
  ["off", "Off", "No current on the graph"],
];
// the same choices as the clock's NIGHT DIM menu, and any hour from the page
const HOURS = Array.from({ length: 24 }, (_, h) => [String(h), `${(h + 11) % 12 + 1} ${h < 12 ? "AM" : "PM"}`]);
const NIGHT_PCTS = ["8", "10", "15", "20", "25", "30", "40", "50", "60", "75", "100"];
// the screens, in the order the cards show them
const SCREENS = [["graph", "Tide graph"], ["level", "Water level"], ["event", "Next tide"], ["current", "Current now"], ["clock", "Clock and moon"]];
// the same choices as the clock's own ROTATE SCREENS menu (core/menu.c)
const ROTATES = [["press", "Only on a button press"], ["10", "10 s"], ["15", "15 s"], ["30", "30 s"], ["60", "1 min"], ["300", "5 min"], ["600", "10 min"], ["900", "15 min"]];

const select = (key, options, props = {}) => el("select", { name: key, id: `cfg-${key}`, ...props },
  ...options.map(([v, t]) => el("option", { value: v }, t)));
const check = (key, text) => el("label", { class: "check" }, el("input", { type: "checkbox", name: key, id: `cfg-${key}` }), text);
const field = (text, input, cls = "f") => el("label", { class: cls }, text, input);
const num = (key, min, max, step = 1) => el("input", { type: "number", name: key, id: `cfg-${key}`, min, max, step });
const fieldset = (legend, ...kids) => el("fieldset", {}, el("legend", {}, legend), ...kids);
const row = (...kids) => el("div", { class: "row" }, ...kids);
const hint = (text, props = {}) => el("p", { class: "hint", ...props }, text);
const toggle = (name, id, label) => el("label", { class: "switch" }, el("span", { class: "visually-hidden" }, label),
  el("input", { type: "checkbox", role: "switch", name, id }),
  el("span", { class: "on-t", "aria-hidden": "true" }, "On"), el("span", { class: "off-t", "aria-hidden": "true" }, "Off"));
// a choice of two or three side by side: radios in a fieldset
const segment = (key, legend, options) => el("fieldset", { class: "plain" }, el("legend", {}, legend),
  el("div", { class: "segr" }, ...options.map(([v, t]) => el("label", { id: `cfg-${key}-${v}-f` },
    el("input", { type: "radio", name: key, value: v, id: `cfg-${key}-${v}` }), t))));
// the sun and the moon on the graph's top row, as one choice like the clock's SKY ROW menu
const SKIES = [["both", "Sun and moon"], ["sun", "Sun"], ["moon", "Moon"], ["off", "Off"]];
const skyOf = (s) => (s.sun === "on" ? (s.moon === "on" ? "both" : "sun") : s.moon === "on" ? "moon" : "off");
/** A closed group that names what's in it, and says how many changes it holds. */
const group = (id, title, what, ...kids) => el("details", { class: "more group", id },
  el("summary", {}, el("span", {}, el("b", {}, title), el("small", {}, what)), el("span", { class: "changed", id: `${id}-n`, hidden: true })), ...kids);
// the settings in each group
const GROUPS = { "cfg-more": ["time", "phase", "min_ft", "max_ft", "lat", "lon"], "cfg-adv": ["past", "partial", "text", "stale"] };
const block = (title, aside, ...kids) => el("div", { class: "set" },
  el("div", { class: "set-h" }, el("h3", {}, title), aside ? el("span", { class: "aside", id: aside.id }, aside.text || "") : ""), ...kids);

/** A picture card: a checkbox or radio, a title, and the clock's own panel. */
function pic(type, key, value, title, sub) {
  const mini = el("div", { class: "mini" });
  const input = el("input", { type, name: key, value, id: `cfg-${key}-${value}` });
  const card = el("label", { class: "pic", id: `cfg-${key}-${value}-card` },
    el("span", { class: "pic-h" }, input, el("span", {}, title, sub ? el("small", {}, sub) : "")),
    el("span", { class: "badge", hidden: true }), mini);
  return { card, mini, input };
}

const RANGE_NOTE = "The water level that fills the graph and the level screen. Choosing a station sets these from its predicted tides.";
const picCards = [];         // {card, mini, input, key, value, entry}

function buildForm() {
  const f = $("cfg");
  const screenPics = SCREENS.map(([v, t]) => ({ ...pic("checkbox", "screens", v, t), key: "screens", value: v }));
  const flowPics = FLOWS.map(([v, t, sub]) => ({ ...pic("radio", "flow", v, t, sub), key: "flow", value: v }));
  picCards.push(...screenPics, ...flowPics);
  const markInput = el("input", { type: "number", name: "mark_ft", id: "cfg-mark_ft", min: -5, max: 20, step: 0.1, inputmode: "decimal" });
  f.append(
    el("div", { class: "part", id: "set-brightness" },
      block("Brightness", { id: "cfg-brightness-out" },
        el("label", { class: "visually-hidden", for: "cfg-brightness" }, "Brightness"),
        el("input", { type: "range", name: "brightness", id: "cfg-brightness", min: 1, max: 100, step: 1, "aria-describedby": "cfg-brightness-note" }),
        hint("At 15 % the whole clock should draw about 2.5 W or less. Brighter draws more, up to about 3.7 W, which may be too much for some clocks.", { id: "cfg-brightness-note" })),
      el("div", { class: "set" },
        el("div", { class: "set-h" }, el("h3", { id: "cfg-night-h" }, "Night dimming"), toggle("night_on", "cfg-night-on", "Night dimming")),
        el("div", { class: "grid3", id: "cfg-night-times" },
          field("From", select("night_from", HOURS)), field("Until", select("night_to", HOURS)),
          field("Dim to", select("night_pct", NIGHT_PCTS.map((p) => [p, `${p} %`])))),
        hint("By the clock's time. At night the clock is never brighter than this, a button press included."))),
    el("div", { class: "part", id: "set-screens" },
      block("Screens", { id: "cfg-screens-count" },
        el("div", { class: "pics", role: "group", "aria-labelledby": "cfg-screens-h" }, ...screenPics.map((p) => p.card)),
        hint("Current now is a prediction for the current station, not for navigation or diving. It shows only with a current station.", { id: "cfg-current-note" }),
        el("div", { class: "grid2" },
          field("Change screen every", select("rotate", ROTATES)),
          field("Screen at power on", select("screen", SCREENS))),
        hint("The screen it starts on, until you press the button.", { id: "cfg-screen-note" }))),
    el("div", { class: "part", id: "set-graph" },
      block("Tide graph", null,
        el("div", { class: "grid2" },
          segment("graph", "Graph shows", [["day", "Today"], ["ahead", "Next 24 hours"], ["rolling", "Rolling"]]),
          field("Sky, on the top row", select("sky", SKIES))),
        hint("Today runs midnight to midnight under the hour marks. Next 24 hours keeps each column under its mark but shows the next time that hour comes round: the last 3 hours stay, and tomorrow's are dimmed.")),
      block("Current style", { id: "cfg-flow-aside", text: "how moving water shows" },
        el("div", { class: "pics flows", role: "radiogroup", "aria-label": "Current style" }, ...flowPics.map((p) => p.card)),
        hint("", { id: "cfg-flow-note" }),
        check("slack", "Slack water marks"),
        hint("Violet: on the graph's bottom row in the hours the current turns, and the next slack's time on the Current now screen.", { id: "cfg-slack-note" })),
      el("div", { class: "set" },
        el("div", { class: "set-h" }, el("h3", {}, "Tide mark"), toggle("mark_on", "cfg-mark-on", "Tide mark")),
        field("Below (ft)", markInput),
        hint("A red line across the hours when the water is below this height: for a beach, a dock or a boat ramp. It is accurate to one row of the graph (about 2 ft on the usual scale), so take it as a mark, never as a promise that the water is deep or shallow enough.", { id: "cfg-mark-note" }))),
    el("div", { class: "part", id: "set-time" },
      el("div", { class: "set" }, el("div", { class: "grid2" },
        field("Time zone", select("zone", ZONES.map(([v, t]) => [v, `${t} (${v})`]))),
        segment("clock", "Clock", [["12", "12 hour"], ["24", "24 hour"]])))),
    group("cfg-more", "More settings", "clock face, height range, location",
      fieldset("Clock and moon screen",
        row(check("time", "Time"), check("phase", "Moon phase")),
        hint("With both off the clock skips this screen.")),
      fieldset("Height range",
        row(field("Lowest (ft)", num("min_ft", -20, 40)), field("Highest (ft)", num("max_ft", -20, 40))),
        el("p", { class: "hint", id: "cfg-range-note" }, RANGE_NOTE)),
      fieldset("Location",
        row(field("Latitude", num("lat", -90, 90, 0.001)), field("Longitude", num("lon", -180, 180, 0.001)),
          el("button", { type: "button", class: "tool", id: "cfg-from-station" }, "Use the tide station's")),
        hint("Where the clock is, for its sunrise, sunset, moonrise and moonset. Choosing a tide station sets it."))),
    group("cfg-adv", "Advanced", "rolling graph, bar tops, menu text, GPS warning",
      fieldset("Graph",
        row(check("rolling", "Rolling graph, around now"), field("Hours before now", num("past", 0, 23))),
        hint("The hours before now and the hours ahead, moving along an hour at a time. Its columns don't line up with the hour marks on the case."),
        row(check("partial", "Part-lit bar tops")),
        hint("The top LED of each bar is dimmer when the water fills only part of it. Off: every LED is fully lit, and heights are rounded.")),
      fieldset("On the clock",
        row(field("Menu text speed", select("text", [["slow", "Slow"], ["medium", "Medium"], ["fast", "Fast"]]))),
        hint("How fast long words scroll in the menu on the clock's button."),
        row(field("Warn when GPS has been silent for (minutes)", num("stale", 1, 10000))),
        hint("The clock sets its time from GPS and keeps running without it. If it hasn't heard from GPS for this long, an amber dot pulses in the top right corner of the panel. The tides and time still show, and the dot goes away when GPS comes back. If you see it often, move the clock nearer a window.", { id: "cfg-stale-note" })))
  );
  $("cfg-screens-count").parentElement.querySelector("h3").id = "cfg-screens-h";
  f.addEventListener("change", onFormChange);
  f.addEventListener("input", (e) => {
    if (e.target.name === "brightness") $("cfg-brightness-out").textContent = `${e.target.value} %`;
  });
  $("cfg-from-station").addEventListener("click", () => {
    const pos = stationPosition();
    if (!pos) { say("cfg-status", "Choose a tide station first, under Stations.", "bad"); return; }
    applyChange({ lat: pos.lat.toFixed(3), lon: pos.lon.toFixed(3) });
  });
}

/** The cards' panels, once the cards' clock is running. */
function buildCards() {
  for (const p of picCards) {
    const what = p.key === "flow" ? { flow: p.value } : { mode: SCREEN_MODES.indexOf(p.value) };
    p.entry = cards.add(p.mini, p.card, what, `${p.card.querySelector(".pic-h > span").firstChild.textContent}, on the clock`);
  }
}

/** The notes on the cards: what the preview's station or the clock can't show. */
function drawCardNotes() {
  const hasCurrent = previewPack ? !!previewPack.info?.current : !!samplePack?.current;
  const cur = picCards.find((p) => p.value === "current");
  if (cur) {
    const badge = cur.card.querySelector(".badge");
    badge.textContent = "No current station";
    badge.hidden = hasCurrent;
  }
  if ($("cfg-flow-note")) {
    $("cfg-flow-note").textContent = hasCurrent ? "Without a current station the bars stay blue, whatever the style."
      : "The preview's station has no current station, so these look alike: choose a current station to see them.";
  }
}

// settings that are on or off
const ONOFF = ["partial", "slack", "sun", "moon", "time", "phase"];

function fillForm(s) {
  settingsNow = { ...s };
  const f = $("cfg");
  const on = new Set((s.screens || "").split(","));
  for (const [v] of SCREENS) $(`cfg-screens-${v}`).checked = on.has(v);
  $("cfg-screens-count").textContent = `${SCREENS.filter(([v]) => on.has(v)).length} of ${SCREENS.length} on`;
  for (const k of ONOFF) if ($(`cfg-${k}`)) $(`cfg-${k}`).checked = s[k] === "on";
  for (const k of ["screen", "zone", "text", "past", "min_ft", "max_ft", "lat", "lon", "stale", "brightness"]) {
    const input = f.elements[k];
    if (input && s[k] !== undefined) input.value = s[k];
  }
  for (const k of ["graph", "flow", "clock"]) {
    for (const r of f.querySelectorAll(`input[name="${k}"]`)) r.checked = r.value === s[k];
  }
  // Rolling joins Today and Next 24 hours only while it's the one in use
  $("cfg-graph-rolling-f").hidden = s.graph !== "rolling";
  $("cfg-rolling").checked = s.graph === "rolling";
  const rot = $("cfg-rotate");
  if (s.rotate !== undefined && ![...rot.options].some((o) => o.value === s.rotate)) rot.append(el("option", { value: s.rotate }, `${s.rotate} s`));
  rot.value = s.rotate;
  $("cfg-sky").value = skyOf(s);
  // night: off, or from-to hours
  const night = /^(\d+)-(\d+)$/.exec(s.night || "");
  $("cfg-night-on").checked = !!night;
  $("cfg-night_from").value = night ? night[1] : "22";       // off: the menu's 10P-6A, ready to switch on
  $("cfg-night_to").value = night ? night[2] : "6";
  const pct = $("cfg-night_pct");
  if (s.night_pct !== undefined && ![...pct.options].some((o) => o.value === s.night_pct)) pct.append(el("option", { value: s.night_pct }, `${s.night_pct} %`));
  if (s.night_pct !== undefined) pct.value = s.night_pct;
  for (const k of ["night_from", "night_to", "night_pct"]) $(`cfg-${k}`).disabled = !night;
  // the tide mark: off, or a height
  const mark = s.mark && s.mark !== "off" ? s.mark : null;
  $("cfg-mark-on").checked = !!mark;
  if (mark) $("cfg-mark_ft").value = mark;
  $("cfg-mark_ft").disabled = !mark;
  // only a rolling graph has hours before now; the start screen matters only without rotation
  $("cfg-past").closest("label").hidden = s.graph !== "rolling";
  const onPress = s.rotate === "press" || s.rotate === "0";
  $("cfg-screen").closest("label").hidden = $("cfg-screen-note").hidden = !onPress;       // the rotation moves on by itself
  showScreenButtons(on);
  $("cfg-brightness-out").textContent = `${s.brightness} %`;
  $("cfg-brightness").max = 100;
  syncCards();
  updateBar();
}

let cardsSynced = "";
/** The cards take the preview's settings (other than the screens), and are drawn again if they changed. */
function syncCards() {
  if (!cards) return;
  const key = JSON.stringify({ ...settingsNow, screens: 0, rotate: 0, screen: 0 });
  if (key === cardsSynced) return;
  cardsSynced = key;
  cards.settings(settingsNow);
  cards.drawAll(previewUtc());
}

function formValue(name) {
  const f = $("cfg");
  if (name === "screens") return SCREEN_TOKENS.filter((v) => $(`cfg-screens-${v}`).checked).join(",");
  if (ONOFF.includes(name)) return f.elements[name].checked ? "on" : "off";
  if (name === "night") return $("cfg-night-on").checked ? `${$("cfg-night_from").value}-${$("cfg-night_to").value}` : "off";
  if (name === "mark") {
    const v = parseFloat($("cfg-mark_ft").value);
    return $("cfg-mark-on").checked ? (Number.isFinite(v) ? Math.max(-5, Math.min(20, v)) : 2).toFixed(1) : "off";
  }
  if (["graph", "flow", "clock"].includes(name)) return f.querySelector(`input[name="${name}"]:checked`)?.value ?? "";
  return String(f.elements[name].value).trim();
}

// form controls that make up one setting
const PART_OF = { night_on: "night", night_from: "night", night_to: "night", mark_on: "mark", mark_ft: "mark" };

async function onFormChange(e) {
  const name = PART_OF[e.target.name] || e.target.name;
  if (!name) return;
  if (name === "sky") {
    await applyChange({ sun: /both|sun/.test(e.target.value) ? "on" : "off", moon: /both|moon/.test(e.target.value) ? "on" : "off" });
    return;
  }
  if (name === "rolling") { await applyChange({ graph: e.target.checked ? "rolling" : "day" }); return; }
  if (name === "mark" && e.target.name === "mark_on" && e.target.checked && !$("cfg-mark_ft").value) $("cfg-mark_ft").value = "2.0";
  const value = formValue(name);
  if (name === "screens" && !value) {
    say("cfg-status", "Keep at least one screen on.", "bad");
    fillForm(settingsNow);
    return;
  }
  // a pair: both bounds go together, so the clock can check them together
  const change = name === "min_ft" || name === "max_ft"
    ? { min_ft: formValue("min_ft"), max_ft: formValue("max_ft") }
    : { [name]: value };
  await applyChange(change);
}

/** Settings onto the preview only, one at a time if it refuses them together. */
async function toPreview(values) {
  await sim.set(values).catch(async () => {
    for (const [k, v] of Object.entries(values)) await sim.set({ [k]: v }).catch(() => {});
  });
  fillForm(await sim.get());
}

/** Preview first (the clock's own checks), then the connected clock. */
async function applyChange(change, { show = true } = {}) {
  try {
    await sim.set(change);
  } catch (err) {
    say("cfg-status", `${Object.keys(change).join(" and ")}: ${err.message}`, "bad");
    fillForm(await sim.get());
    return false;
  }
  const before = settingsNow;
  fillForm(await sim.get());
  let screen = change.screen;
  if (screen !== undefined) showScreen(SCREEN_MODES.indexOf(screen));
  else screen = showChange(change, before);
  if ("night" in change || "night_pct" in change) showNight();
  ownTicks(change);
  if (!clock) {
    for (const k of Object.keys(change)) chosen.add(k);
    say("cfg-status", `Shown on the preview. ${phone ? "Copy the link for your computer to send it there." : stale ? "It goes to the clock once its firmware is updated." : "Connect the clock to send it there."}`);
    updateBar();
    return true;
  }
  try {
    await clock.set(change);
    Object.assign(onClock, change);
    if (show) showOnClock(screen);
    say("cfg-status", `Changed on the clock. Save to keep it after the clock restarts.`);
  } catch (err) {
    say("cfg-status", `The clock refused it: ${err.message}`, "bad");
  }
  updateBar();
  refreshUsb();
  return true;
}

$("cfg-read").addEventListener("click", async () => {
  await refreshUsb();
  if (!clock) return;
  await toPreview({ ...onClock, ...tickedChange() });
  say("cfg-status", "Read the clock's settings.", "good");
});

// what a reset may leave alone: where the clock is
const PLACE_KEYS = ["lat", "lon", "zone", "min_ft", "max_ft"];

$("cfg-defaults").addEventListener("click", () => {
  $("reset-what").textContent = clock
    ? "Every setting goes back to what this clock's firmware starts with. It shows on the clock at once, and Undo brings the saved settings back until you save."
    : "Every setting on the preview goes back to a new clock's. Nothing is sent to a clock.";
  $("reset-dlg").returnValue = "";
  $("reset-dlg").showModal();
});
$("reset-dlg").addEventListener("close", () => { if ($("reset-dlg").returnValue === "reset") resetAll($("reset-keep").checked); });

/** The clock's own defaults (its firmware may have others than this page's), keeping the place if asked. */
async function resetAll(keep) {
  const was = new Set(chosen);
  chosen.clear();
  if (!clock) {
    const kept = keep ? pick(PLACE_KEYS.filter((k) => settingsNow[k] !== undefined)) : {};
    await sim.defaults();
    await sim.set(kept).catch(() => {});
    for (const k of Object.keys(kept)) if (was.has(k)) chosen.add(k);
    fillForm(await sim.get());
    await retick();
    say("cfg-status", `The preview is back to a new clock's settings${keep ? ", with the place kept" : ""}.`, "good");
    return;
  }
  try {
    const here = keep ? Object.fromEntries(PLACE_KEYS.filter((k) => onClock[k] !== undefined).map((k) => [k, onClock[k]])) : {};
    // a current budget lowered with tidepack.py protects this board, and the page has no control for it: never raised here
    const budget = onClock.budget;
    await clock.defaults();
    if (+budget < +((await clock.get()).budget)) here.budget = budget;
    if (Object.keys(here).length) await clock.set(here);
    onClock = await clock.get();
    clockUnsaved = true;
    await toPreview(onClock);
    await retick();
    say("cfg-status", `The clock is back to its defaults${keep ? ", with its place kept" : ""}. Save to keep them, or Undo.`, "good");
  } catch (err) { say("cfg-status", `The clock refused it: ${err.message}`, "bad"); }
  updateBar();
  refreshUsb();
}

// ---- the clock bar: what the clock has that isn't saved, Undo and Save --------------------

let saved = {};              // what Undo goes back to: the clock's saved settings, or the page's starting ones
let onClock = {};            // the connected clock's settings now (saved plus what the page sent)
let savedKnown = true;       // false: the clock had changes not saved before the page came, so only it knows what's saved
const chosen = new Set();    // with no clock: the settings chosen here, for the clock that's connected next (or a link)
let chosenFrom = "";         // "link": they came in a link
let phone = false;           // this browser can't reach the clock (no Web Serial): it copies a link instead
let wasOpen = false;

/** Changes not saved on the clock; with none connected, the settings chosen here and not sent. */
function pending() {
  if (clock) return changes(saved, { ...onClock, ...owed });
  const keys = [...chosen];
  return { count: countKeys(keys), keys };
}
const unsavedOnClock = () => !!clock && (pending().count > 0 || (clockUnsaved && !savedKnown));
/** A station file is built (or opened) and isn't on a clock. */
const stationPending = () => !!built && !built.sent;
/** The chosen stations' file is built and matches NOAA: Save may send it. Nothing else is ever sent. */
const stationReady = () => stationPending() && !making && built.key === choiceKey() && !!built.check?.passed;

/** The closed groups say how many changes they hold. */
function countGroups() {
  const { keys } = pending();
  for (const [id, mine] of Object.entries(GROUPS)) {
    const badge = $(`${id}-n`);
    if (!badge) continue;
    const rolling = id === "cfg-adv" && keys.includes("graph") && (settingsNow.graph === "rolling" || saved.graph === "rolling");
    const n = countKeys(keys.filter((k) => mine.includes(k))) + (rolling ? 1 : 0);
    badge.textContent = `${n} changed`;
    badge.hidden = !n;
  }
}

/** The station choice that no clock has yet, in words: what differs from the clock's. */
function stationWaits() {
  const i = clock && lastInfo && !lastInfo.builtIn ? lastInfo : null, cur = theCurrent();
  if (i && i.station === choice.tide) {
    if (i.current && !cur) return "current turned off,";
    if (cur && (i.current !== cur || i.bin !== choice.bin)) return "new current station";
    return built?.opened ? "opened station file" : "station adjustment";
  }
  return cur ? "new stations" : "new station";
}

/** What the bar says isn't done yet: "2 changes and new stations not saved". */
function barText(count) {
  if (saving) return saving.text;
  const parts = [], not = clock ? "not saved" : "not sent";
  if (count) parts.push(`${count} change${count === 1 ? "" : "s"}`);
  else if (unsavedOnClock()) parts.push("changes");
  let text = "";
  if (stationNotSent()) {
    const what = stationWaits(), first = parts.length ? `${parts[0]} ${not} · ` : "";
    if (making || soon) text = `${first}checking the stations…`;
    else if (!stationReady()) text = `${first}${what.replace(/,$/, "")} can't be ${clock ? "saved" : "sent"}`;
    else parts.push(what);
  }
  text ||= parts.length ? `${parts.join(" and ")} ${not}` : clock ? "Saved" : "No changes";
  return text[0].toUpperCase() + text.slice(1);
}

function updateBar() {
  const { count } = pending();
  const open = count > 0 || unsavedOnClock() || stationNotSent();
  const text = barText(count);
  $("cb-count").textContent = text;
  $("cb-changes").classList.toggle("none", !open);
  $("cfg-save").disabled = !clock || updating || !!saving || !!making?.slow || !(unsavedOnClock() || (stationNotSent() && (stationReady() || making || soon)));
  $("cb-undo").disabled = updating || !!saving || !open;
  // spoken once when changes appear, and once when they're gone, not on every change
  if (open !== wasOpen && !saving && !making) $("cb-say").textContent = open ? `${text}.` : clock ? "Everything is saved." : "";
  if (!saving && !making) wasOpen = open;
  countGroups();
  if (clock) {
    $("usb-settings").textContent = unsavedOnClock() ? "Changed, not saved" : clockDefault ? "Defaults (never saved)" : "Saved";
    $("usb-settings").className = unsavedOnClock() ? "unsaved" : "";
  }
  // the state of the clock
  const dot = $("cb-dot");
  dot.className = `dot${clock ? " on" : stale ? " amber" : ""}`;
  $("cb-text").textContent = clock ? `Clock connected · firmware ${clock.fwVersion} · ${stationNotSent() ? "still has" : "has"} ${clockStation}`
    : stale ? `Clock connected · update it to change its settings or stations`
    : phone ? "This browser can't connect to the clock" : "No clock connected";
  $("cb-connect").hidden = phone || !!transport || updating;
  $("cb-update").hidden = !stale || updating;
  $("cb-undo").hidden = !!stale;
  $("cfg-save").hidden = !!stale || phone;
}
let clockUnsaved = false;     // INFO says settings=unsaved
let clockDefault = false;     // INFO says settings=default: none ever saved
let clockStation = "";

// ---- Save: the one step that puts things on the clock for good ---------------------------

let saving = null;           // {text}: what the bar says while it goes
let saveWaits = false;       // Save was pressed while a station was being built
let owed = {};               // the settings that go with a station the clock has by now, and that it hasn't taken yet

$("cfg-save").addEventListener("click", () => saveAll());

/** What the clock has, for a message. */
const hasNow = () => (lastInfo?.builtIn ? "Roche Harbor (default)" : clockStation || "its old stations");

/**
 * Everything that waits, in an order that can stop anywhere: the station file (the clock checks it, and
 * keeps its old one until the new one is complete), the settings that go with it, then SAVE. Whatever
 * didn't get there still waits, and the message says what the clock has.
 */
async function saveAll() {
  if (saving || saveWaits || updating || !clock) return;
  if (soon) make();
  if (making) {                               // pressed just as a pick is being built: it goes when that's done
    saveWaits = true;
    while (making) await making.done;
    saveWaits = false;
    if (saving || !clock || (stationNotSent() && !stationReady())) return;      // the page says why
  }
  const link = clock, mine = stationNotSent() && stationReady() ? built : null, had = hasNow();
  const left = stationNotSent() && !mine;             // a station that didn't pass: the settings can be saved without it
  let at = 0, step = "station", rows = [];
  saving = { text: mine ? "Sending the stations… 0 %" : "Saving…" };
  busy++;
  updateButtons();
  $("cb-say").textContent = mine ? "Sending the stations." : "Saving.";
  let words = "", kind = "good";
  try {
    if (mine) {
      const change = withChange();
      rows = WITH.filter((k) => withRows[k]?.on).map((k) => ({ range: "height range", place: "location", zone: "time zone" }[k]));
      mine.tried = true;
      await link.push(mine.blob, crc32(mine.blob), (p) => {
        at = p;
        saving.text = `Sending the stations… ${Math.round(p * 100)} %`;
        updateBar();
      });
      mine.sent = true;
      choice.adopted = true;                  // it's the clock's own now
      owed = change;
      for (const k of WITH) if (withRows[k]) withRows[k].on = false;      // settings like any others from here
    }
    step = "with";
    saving.text = "Saving…";
    updateBar();
    if (Object.keys(owed).length) {
      await link.set(owed);
      Object.assign(onClock, owed);
      owed = {};
    }
    step = "save";
    const now = { ...onClock };
    await link.save();
    saved = now;
    savedKnown = true;
    clockUnsaved = false;
    words = mine ? `Saved. The clock has the new stations${rows.length ? `, with their ${rows.join(", ").replace(/, ([^,]*)$/, " and $1")}` : ""}.`
      : `Saved on the clock.${left ? " The stations you picked aren't on it." : ""}`;
  } catch (err) {
    kind = "bad";
    const why = err.message.replace(/\.$/, ""), gone = clock !== link || transport?.closed;
    const again = gone ? "Connect it and press Save again: nothing here is lost." : "Press Save to try again.";
    if (step === "station") {
      words = `The stations weren't sent${at ? `, stopped at ${Math.round(at * 100)} %` : ""}: ${gone ? "the clock was disconnected" : why}. ${
        at < 1 || !gone ? `The clock still has ${had}, and nothing was saved.` : "Nothing was saved, and the clock says which stations it has once it's connected."} ${again}`;
    } else if (step === "with" && !gone && !/^No answer/.test(why)) {
      // it won't take them, now or later: they're let go, and what else there is still waits for Save
      owed = {};
      words = `The clock has the new stations, but refused the settings that go with them: ${why}. Nothing else was saved yet. Press Save to keep the rest.`;
    } else {
      words = `${mine ? "The clock has the new stations, but its settings aren't saved" : "Not saved"}: ${gone ? "the clock was disconnected" : why}. ${again}`;
    }
  }
  saving = null;
  busy--;
  if (clock !== link) keepOwed();
  if (mine?.sent) {
    linkDone();
    following = "";
  }
  await refreshUsb();
  if (kind === "bad" && step === "with" && clock === link && !Object.keys(owed).length) await toPreview(onClock);
  say("cfg-status", words, kind);
  choiceChanged();
  updateButtons();
  settleFold("station");
}

/** The clock went before it took these: they're kept as settings chosen here, for when it's back. */
function keepOwed() {
  for (const k of Object.keys(owed)) chosen.add(k);
  owed = {};
}

$("cb-undo").addEventListener("click", () => undo());

/**
 * Drops all that waits. The stations go back to the clock's own (none of them had reached it), and the
 * settings to those saved on it (REVERT, which answers as GET); with no clock, to where the preview started.
 */
async function undo() {
  if (saving) return;
  owed = {};
  const station = stationNotSent();
  if (station) await dropStation();
  if (clock) {
    try {
      saved = await clock.revert();
      onClock = { ...saved };
      savedKnown = true;
      clockUnsaved = false;
      await toPreview(onClock);
      await retick();
      say("cfg-status", station ? "Back to the stations and settings saved on the clock." : "Back to the settings saved on the clock.", "good");
    } catch (err) {
      say("cfg-status", `Couldn't undo: ${err.message}`, "bad");
    }
    refreshUsb();
  } else {
    chosen.clear();
    chosenFrom = "";
    await toPreview(revertChange(saved, settingsNow));
    await retick();
    say("cfg-status", "Back to where the preview started.", "good");
  }
  if (movedForNight) showNight();
  updateBar();
}

// a clock with anything not saved, or being sent: say so before the page goes
addEventListener("beforeunload", (e) => {
  if (clock && (saving || pending().count > 0 || stationNotSent())) { e.preventDefault(); e.returnValue = ""; }
});

$("cb-update").addEventListener("click", () => {
  setFold("connect", false);
  $("fw-update").scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
  $("fw-go").focus({ preventScroll: true });
});
$("cb-connect").addEventListener("click", () => connect([{ usbVendorId: SEEED_VID }]));

/** The station chosen here, as a link carries it. */
function linkStation() {
  return choice.tide ? { tide: choice.tide, current: theCurrent(), bin: theCurrent() ? choice.bin : null, ...spot() } : null;
}

/**
 * The link for a computer: the display settings and the station choice in its # part, which never
 * reaches a server. No location; nor what the station's ticked rows set, which the computer works out.
 */
function linkForComputer() {
  return `${location.origin}${location.pathname}${encodeLink(settingsNow, defaults,
    { chosen: [...chosen], skip: Object.keys(tickedChange()), station: linkStation() })}`;
}

let copyLabel = "Copy link for my computer", copyTimer = 0;
$("cb-copy").addEventListener("click", async () => {
  const url = linkForComputer(), button = $("cb-copy");
  $("cb-link").value = url;
  try {
    await navigator.clipboard.writeText(url);
    say("cfg-status", `Link copied. It carries your settings${linkStation() ? " and stations" : ""}, but not your exact location. Open it on a computer, in Chrome or Edge.`, "good");
    button.textContent = "Copied";
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { button.textContent = copyLabel; }, 3000);
  } catch {
    say("cfg-status", "");
    tell("Copy this link and open it on a computer, in Chrome or Edge:", "", { link: url });
    $("cb-link").select();
  }
});

/** What came in a link made on a phone: settings onto the preview, the station shown for a click. */
async function useLink() {
  const settings = decodeLink(location.hash), station = decodeStation(location.hash);
  if (settings) {
    // each is checked by the clock's own code; what it refuses goes nowhere
    const refused = [];
    for (const group of linkGroups(settings)) {
      try {
        await sim.set(group);
        for (const k of Object.keys(group)) chosen.add(k);
      } catch { refused.push(...Object.keys(group)); }
    }
    chosenFrom = "link";
    fillForm(await sim.get());
    const n = countKeys([...chosen]);
    say("cfg-status", `${n} setting${n === 1 ? "" : "s"} came from a link and ${n === 1 ? "is" : "are"} on the preview${
      refused.length ? ` (not ${refused.join(", ")}: the clock doesn't take what the link says)` : ""}. ${
      phone ? "Copy the link again for a computer." : "Connect the clock to send them, then save."}`, refused.length ? "bad" : "", true);
  }
  if (station) await showLinkStation(station);
  updateBar();
}
/** A link's settings one by one, the height range as a pair (each end is checked against the other). */
function linkGroups(s) {
  const { min_ft, max_ft, ...rest } = s;
  const out = Object.entries(rest).map(([k, v]) => ({ [k]: v }));
  if (min_ft !== undefined || max_ft !== undefined) {
    out.push({ min_ft: min_ft ?? settingsNow.min_ft, max_ft: max_ft ?? settingsNow.max_ft });
  }
  return out;
}
/** A link is used once: gone from the address when its settings are on a clock and its station is sent or put aside. */
function linkUsed() {
  if (location.hash.startsWith("#set&") && $("st-link").hidden) history.replaceState(null, "", location.pathname + location.search);
}

// ---- the real clock over USB --------------------------------------------------------

async function connect(filters) {
  let port;
  try {
    port = await navigator.serial.requestPort(filters ? { filters } : {});
  } catch {
    return;              // the person closed the chooser
  }
  await openPort(port);
}

// A Seeed board that didn't answer HELLO: most likely the clock on its original
// firmware. Kept so the person can choose to restart it into the bootloader.
let legacyPort = null;

function showLegacy(port) {
  legacyPort = port;
  $("legacy-ack").checked = false;
  $("legacy-boot").disabled = true;
  $("legacy").hidden = !port;
}

async function openPort(port) {
  showLegacy(null);
  hideUpdate();
  say("usb-status", "Connecting…");
  const t = new SerialTransport(port);
  try {
    await t.open();
  } catch (err) {
    say("usb-status", `Couldn't open the port: ${err.message}. If another program (a serial monitor, TidalSim) has it open, close that first.`, "bad");
    return;
  }
  const link = new Link(t);
  try {
    $("usb-hello").textContent = await link.hello();
  } catch (err) {
    await t.close();
    if (port.getInfo().usbVendorId === SEEED_VID) {
      say("usb-status", "The clock didn't answer as the new firmware. Nothing was sent to it apart from that question.", "bad");
      showLegacy(port);
    } else {
      say("usb-status", `${err.message} Is it the clock's port?`, "bad");
    }
    return;
  }
  transport = t;
  clockUnsaved = false;
  if (olderVersion(link.fwVersion, pageFw())) {
    stale = link;
    lock(true);
    showUpdate("Update the clock's firmware",
      `This clock runs firmware ${link.fwVersion ?? "1.1 or earlier"}, and this page goes with ${pageFw()}. Its settings and stations are locked until it's updated. `
      + `What you've chosen here is kept, and goes on as changes to save once it is.${siteFw ? "" : " This copy of the page has no firmware to install: use tideclock.xensoft.com."}`);
    say("usb-status", "Connected. The clock needs an update first.");
    await refreshUsb();
    updateButtons();
    return;
  }
  await takeClock(link);
}

/**
 * A clock on this firmware: its settings come onto the page, and what was chosen here before it
 * was connected (or came in a link, or wasn't saved when it was unplugged) goes onto it as
 * changes not saved, which Save keeps and Undo drops.
 */
async function takeClock(link) {
  const mine = pick([...chosen].filter((k) => settingsNow[k] !== undefined)), from = chosenFrom;
  clock = link;
  saved = {};
  onClock = {};
  lastInfo = null;
  following = "";
  await refreshUsb();
  if (clock !== link) return;
  // the cable went just as the clock took the stations: it has them, and only what goes with them waits
  if (stationPending() && built.key === choiceKey() && sameAsClock() && String(lastInfo.years) === String(built.info.years)
    && (built.tried || !built.opened)) {
    if (built.tried) Object.assign(mine, withChange());
    built.sent = true;
    choice.adopted = true;
  }
  chosen.clear();
  chosenFrom = "";
  await toPreview(onClock);
  say("cfg-status", "");
  say("usb-status", "Connected.", "good");
  const change = Object.fromEntries(Object.entries(mine).filter(([k, v]) => String(onClock[k]) !== String(v)));
  const n = countKeys(Object.keys(change)), one = n === 1;
  if (n) {
    const ok = await applyChange(change, { show: false });
    if (!clock) { for (const k of Object.keys(change)) chosen.add(k); return; }     // gone again: kept for the next time
    const which = from === "link" ? (one ? "The setting from the link" : `The ${n} settings from the link`)
      : `The ${one ? "change" : `${n} changes`} you made before connecting`;
    if (ok) {
      say("cfg-status", `${which} ${one ? "is" : "are"} on the clock now, not saved yet. Save keeps ${one ? "it" : "them"}, Undo drops ${one ? "it" : "them"}.`, "", true);
    }
  }
  await retick();
  linkUsed();
  drawCardNotes();
  showDate();
  updateButtons();
  asked.clear();
  // (the button that was pressed is gone: the focus goes to the section's line)
  if (document.activeElement === document.body || $("connect-body").contains(document.activeElement)) $("connect-fold").focus({ preventScroll: true });
  settleFold("connect", true);
  settleFold("station", true);
  poll();
}

/** The clock is going: what it hasn't saved is kept here, for when it's back. Returns how many changes. */
function keepUnsaved() {
  if (!clock) return 0;
  const { keys, count } = pending();
  for (const k of keys) chosen.add(k);
  owed = {};
  return count;
}

function showUpdate(title, why) {
  $("fw-update-title").textContent = title;
  $("fw-update-why").textContent = why;
  $("fw-go").hidden = !siteFw;
  $("fw-go").textContent = siteFw ? `Install firmware ${siteFw.version}` : "Install the firmware";
  say("fw-status", "");
  $("fw-update").hidden = false;
}

function hideUpdate() {
  stale = null;
  lock(false);
  if (!updating) $("fw-update").hidden = true;
}

/** The firmware this page goes with: the site's, or where it offers none, its own copy of the core. */
const pageFw = () => siteFw?.version ?? sim.fwVersion;

/**
 * A clock on older firmware: every setting and the stations are locked, for the keyboard too, and
 * the bar has Update in place of Undo and Save. Nothing is sent to it but the update.
 */
function lock(on) {
  document.body.classList.toggle("fw-stale", on);
  for (const id of ["cfg", "cfg-actions", "station-body"]) $(id).inert = on;
}

async function disconnect(note = "Disconnected.", kind = "") {
  const t = transport, kept = keepUnsaved(), one = kept === 1;
  clock = null;
  transport = null;
  hideUpdate();
  if (t) await t.close();
  $("usb-info").hidden = true;
  say("usb-status", `${note}${kept ? ` The ${one ? "change" : `${kept} changes`} it hadn't saved ${one ? "is" : "are"} still here, and ${
    one ? "goes" : "go"} back on when you connect it.` : ""}`, kind, !!kept && !saving);
  clockUnsaved = false;
  clockStation = "";
  if (choice.adopted) clearChoice();
  showDate();
  drawCardNotes();
  updateButtons();
}

let lastInfo = null;
let busy = 0;                // sending a station or settings: no polling meanwhile

/**
 * INFO and GET together: the station (which the preview follows), the clock's settings, and
 * whether they're saved. Both go out at once, so no change of the page's comes between them.
 */
async function refreshUsb() {
  const l = clock || stale;
  if (!l) return;
  try {
    busy++;
    const [text, got] = await Promise.all([l.cmd("INFO"), clock ? l.get() : null]);
    if (l !== clock && l !== stale) return;
    const i = parseInfo(text);
    $("usb-info").hidden = false;
    $("usb-station").textContent = i.builtIn ? "Roche Harbor (default)"
      : `${i.station}${i.years ? `, ${i.years.join(" to ")}` : ""}${i.source ? ` (${i.source})` : ""}`;
    $("usb-current").textContent = i.current ? `${i.current}${i.bin != null ? `, bin ${i.bin}` : ""}` : "None";
    lastInfo = i;
    if (clock) {
      await readState(i, got);
      followClock(i);
    } else $("usb-settings").textContent = "Locked until it's updated";
  } catch (err) {
    if (l === clock || l === stale) await disconnect(`Lost the clock: ${err.message}`, "bad");
  } finally {
    busy--;
  }
  updateButtons();
}

/** The clock's settings as it gives them now: its own menu, or another program, may have changed or saved them. */
async function readState(i, got) {
  const first = !Object.keys(onClock).length, had = first ? 0 : pending().count;
  const moved = first ? [] : changes(onClock, got).keys;
  onClock = { ...got };
  clockUnsaved = i.settings === "unsaved";
  clockDefault = i.settings === "default";
  if (!clockUnsaved) {
    saved = { ...got };
    savedKnown = true;
    if (had > 0) say("cfg-status", "The clock saved its settings (from its own menu), these changes with them.", "good");
  } else if (first) {
    saved = { ...got };
    savedKnown = false;
  }
  if (moved.length) await toPreview(Object.fromEntries(moved.map((k) => [k, got[k]])));
}

// while the page is in view, INFO every few seconds: the clock's own menu may save or change things
let pollTimer = 0;
function poll() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    if (!clock) return;
    const typing = document.activeElement?.matches('#cfg input[type="number"]');
    if (!document.hidden && !busy && !updating && !typing) await refreshUsb();
    poll();
  }, 4000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && clock) refreshUsb(); });

/**
 * The preview follows the connected clock's station: the same file, rebuilt from its constants (or
 * the browser's copy of it), or the built-in station. Offline, or a station NOAA doesn't know: the
 * preview keeps its station and says so.
 */
let following = "";
async function followClock(i) {
  const want = JSON.stringify([i.station, i.current, i.bin, i.offset, i.factor]);
  if (want === following) return;
  following = want;
  adoptStation(i, built?.sent ? built.info : null);
  if (i.builtIn) {
    clockStation = "Roche Harbor (default)";
    if (stationPending()) showPending();
    else {
      previewPack = { info: null, key: "built-in" };
      await previewStation(null);
      setPreviewName(null, "No station chosen yet, so it uses Roche Harbor.");
    }
    updateBar();
    return;
  }
  clockStation = `${i.station}${i.current ? ` + ${i.current}` : ""}`;
  updateBar();
  // the station file this page just built and sent: no need to build it again
  if (built?.sent && built.info.tide.id === i.station && (built.info.current?.id ?? null) === i.current
    && (i.bin == null || built.info.current?.bin === i.bin)) {
    clockStation = `${built.info.tide.name}${built.info.current ? ` + ${built.info.current.name}` : ""}`;
    previewPack = { blob: built.blob, info: built.info };
    await previewStation(built.blob);
    setPreviewName(built.info);
    updateBar();
    return;
  }
  if (stationPending()) showPending();
  else $("pv-station").textContent = `Preview: getting the clock's station (${clockStation})…`;
  try {
    const out = await packForInfo(noaa, i, { storage: localStorage });
    if (following !== want) return;
    const inf = packInfo(out.blob);
    clockStation = `${inf.tide.name}${inf.current ? ` + ${inf.current.name}` : ""}`;
    adoptStation(i, inf);
    updateBar();
    if (stationPending()) return;
    previewPack = { ...out, info: inf };
    await previewStation(out.blob);
    setPreviewName(inf);
  } catch (err) {
    if (following !== want || stationPending()) return;
    setPreviewName(previewPack ? previewPack.info : samplePack, `The clock's station (${clockStation}) couldn't be fetched (${err.message.replace(/\.$/, "")}), so the preview shows ${previewPack?.info ? "the station it had" : "the sample station"}.`);
  }
  updateBar();
}

/** The preview keeps a station that's built and not sent, whatever the clock has. */
function showPending() { setPreviewName(built.info, clock ? "Not on the clock yet: Save sends it." : ""); }

function updateButtons() {
  const on = !!clock;
  updateBar();
  $("usb-connect").hidden = !!transport;
  $("usb-any").hidden = !!transport;
  $("usb-disconnect").hidden = !transport;
  $("usb-connect").disabled = $("usb-any").disabled = updating;
  $("usb-boot").disabled = !transport || updating;
  $("fw-again").disabled = !on || !siteFw || updating;
  $("fw-go").disabled = updating;
  $("legacy-boot").disabled = updating || !$("legacy-ack").checked;
  $("cfg-read").disabled = !on;
  const differs = stationNotSent(), ready = built?.key === choiceKey();
  $("st-download").disabled = !choice.tide || !!making || !!saving || (stationPending() && ready && !built.check?.passed);
  $("st-drop").hidden = !differs || !choice.tide || !!saving;
  $("st-drop").textContent = on && lastInfo && !lastInfo.builtIn ? "Keep the clock's station" : "Clear the choice";
  // a check that NOAA has to answer can be stopped, and asked for again
  $("st-again").hidden = !choice.tide || !differs || !!saving || !!soon || !(making ? making.slow : !ready || built.check?.error);
  $("st-again").textContent = making ? "Cancel" : "Check it again";
  $("st-with").hidden = !differs || !ready || !built.info;
  $("st-same").hidden = !(on && choice.tide && !differs);
  $("st-when").hidden = phone;
  drawFolds();
}

$("usb-connect").addEventListener("click", () => connect([{ usbVendorId: SEEED_VID }]));
$("usb-any").addEventListener("click", () => connect(null));
$("usb-disconnect").addEventListener("click", () => disconnect());
$("legacy-ack").addEventListener("change", () => updateButtons());
$("legacy-boot").addEventListener("click", () => {
  if (legacyPort && $("legacy-ack").checked) runUpdate(legacyPort, "legacy");
});
$("fw-go").addEventListener("click", () => { if (transport) runUpdate(transport.port, "fw"); });
$("fw-again").addEventListener("click", () => {
  if (!clock || !siteFw) return;
  showUpdate(`Reinstall firmware ${siteFw.version}`,
    `This clock already runs firmware ${clock.fwVersion}. Reinstalling writes this page's copy onto it again.`);
  $("fw-update").scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
});

// ---- firmware updates over the bootloader's serial port (samba.js) ----------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pickBoot = null;         // resolves the wait for the person to choose the bootloader's port

/**
 * A Seeed port that answers as the bootloader: {io, sam}, or null after ms.
 * appInfo: the restarted port's getInfo(). The firmware restarts only once the
 * 1200-baud request has stood for 100 ms, and opening its port again before
 * then cancels it: so nothing is opened for the first moments, and a port
 * that's still the firmware (same product id) is left alone while the
 * bootloader's (on the XIAO, a different product id) is looked for.
 */
async function findBootloader(ms, appInfo) {
  const start = Date.now();
  await sleep(1200);
  while (Date.now() - start < ms) {
    for (const p of await navigator.serial.getPorts()) {
      const info = p.getInfo();
      if (info.usbVendorId !== SEEED_VID) continue;
      // the same product id may still be the firmware going away; probe it only late, in case
      // a bootloader shares the firmware's id
      if (appInfo && info.usbProductId === appInfo.usbProductId && Date.now() - start < ms * 0.6) continue;
      const found = await tryBootloader(p, 600);
      if (found) return found;
    }
    await sleep(400);
  }
  return null;
}

async function tryBootloader(port, ms) {
  const io = new SerialIO(port);
  try { await io.open(); } catch { return null; }      // still going away, or another program has it
  const sam = new SamBA(io);
  try { await sam.start(ms); return { io, sam }; } catch { await closeSoon(io); return null; }
}

const closeSoon = (io) => Promise.race([io.close().catch(() => {}), sleep(1500)]);

/** A Seeed port that answers as this firmware, or null after ms. */
async function findClock(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await sleep(700);
    for (const p of await navigator.serial.getPorts()) {
      if (p.getInfo().usbVendorId !== SEEED_VID) continue;
      const t = new SerialTransport(p);
      try { await t.open(); } catch { continue; }
      try { await new Link(t).hello(); await t.close(); return p; } catch { await t.close(); }
    }
  }
  return null;
}

async function pickBootloader(prefix) {
  let port;
  try { port = await navigator.serial.requestPort({ filters: [{ usbVendorId: SEEED_VID }] }); } catch { return; }
  const found = await tryBootloader(port, 1500);
  if (!found) {
    say(`${prefix}-status`, "That one didn't answer as the clock's bootloader. Choose another, or unplug the clock, plug it back in, connect and start again.", "bad");
    return;
  }
  $(`${prefix}-pick`).hidden = true;
  pickBoot?.(found);
}
$("fw-pick").addEventListener("click", () => pickBootloader("fw"));
$("legacy-pick").addEventListener("click", () => pickBootloader("legacy"));

/**
 * Restarts the clock on port into its bootloader, writes this page's firmware,
 * and connects to it again. prefix: "fw" (the update box) or "legacy" (the
 * original-firmware box), for the progress bar, status and pick button.
 */
async function runUpdate(port, prefix) {
  const status = `${prefix}-status`, bar = $(`${prefix}-progress`);
  if (!siteFw) { say(status, "This copy of the page has no firmware to install.", "bad"); return; }
  updating = true;
  updateButtons();
  bar.hidden = false;
  bar.value = 0;
  let boot = null;
  try {
    say(status, "Downloading the firmware…");
    const res = await fetch(siteFw.file);
    if (!res.ok) throw new FlashError(`couldn't download the firmware (HTTP ${res.status})`);
    const image = parseUf2(new Uint8Array(await res.arrayBuffer()));

    say(status, "Restarting the clock into its bootloader…");
    const appInfo = port.getInfo();
    if (transport && transport.port === port) {
      const t = transport;
      keepUnsaved();
      transport = null;
      clock = null;
      stale = null;
      lock(false);
      await t.bootloader();
    } else {
      await new SerialTransport(port).bootloader();
    }
    $("usb-info").hidden = true;
    say("usb-status", "Updating the firmware…");
    updateButtons();

    boot = await findBootloader(10000, appInfo);
    if (!boot) {
      say(status, "The clock is in its bootloader. Your browser needs permission to reach it: press the button and choose it in the list (a Seeed device, often named after the XIAO).");
      $(`${prefix}-pick`).hidden = false;
      boot = await new Promise((resolve) => { pickBoot = resolve; });
    }

    await flash(boot.sam, image, (f, words) => {
      bar.value = f;
      say(status, `${words}… ${Math.round(f * 100)} %`);
    });
    await closeSoon(boot.io);
    boot = null;
    say(status, "The new firmware is on. The clock is restarting…");
    const back = await findClock(12000);
    if (back) {
      await openPort(back);
      if (clock) $("fw-update").hidden = true;
      if (clock) say("usb-status", `Updated: the clock runs firmware ${clock.fwVersion}, with its settings and station kept.`, "good");
    } else {
      say("usb-status", "The new firmware is on and the clock is restarting. Connect it again to check it.", "good");
    }
  } catch (err) {
    if (boot) await closeSoon(boot.io);
    say(status, `The update stopped: ${err.message}. Unplug the clock, plug it back in, connect, and run the update again. If its display stays dark, it's waiting in its bootloader, and the update will find it.`, "bad");
    say("usb-status", "The update stopped.", "bad");
  } finally {
    updating = false;
    pickBoot = null;
    $(`${prefix}-pick`).hidden = true;
    bar.hidden = true;
    updateButtons();
  }
}

$("usb-boot").addEventListener("click", async () => {
  if (!transport) return;
  if (!confirm("Restart the clock into its bootloader?\n\nThe display stops updating and a drive named Arduino appears. "
    + "Copy a .uf2 onto it and the clock restarts on that firmware, with its settings and station kept. "
    + "To cancel, unplug the clock and plug it back in: its current firmware is untouched.")) return;
  const t = transport;
  keepUnsaved();
  clock = null;
  transport = null;
  hideUpdate();
  try {
    await t.bootloader();
    say("usb-status", "Restarting into the bootloader. Look for the new drive.", "good");
  } catch (err) {
    say("usb-status", `Couldn't restart it: ${err.message}`, "bad");
  }
  $("usb-info").hidden = true;
  updateButtons();
});

// ---- stations ----------------------------------------------------------------------

let found = null;            // search()'s result: the stations near a place, with the currents the clock can use
// What's shown as chosen. current and bin are remembered while curOn is off. byHand: the tide station was
// picked by the person; adopted: it's simply what the connected clock has.
const choice = { tide: null, current: null, bin: null, curOn: false, byHand: false, adopted: false };
const open = { tide: false, cur: false };          // the two lists, unrolled
const known = new Map();     // stations named by a file, a link or the clock, for when NOAA's lists aren't here
const NEAR = 30;             // miles: as far as a current station is worth offering
// After a search the nearest tide station is picked by itself; false: the list waits for the person.
const PICK_NEAREST = true;

const theCurrent = () => (choice.curOn ? choice.current : null);
const tideOf = (id) => found?.tide.find((s) => s.id === id) ?? known.get(id) ?? null;
const currentOf = (id) => found?.current.find((s) => s.id === id) ?? known.get(id) ?? null;

function stationPosition() {
  const t = tideOf(choice.tide);
  return t?.lat != null ? { lat: t.lat, lon: t.lon } : null;
}

// Station files always run from this year through 2099, the last year NOAA predicts
// (so the last year the file can be checked against).
const LAST_YEAR = 2099;

// where the list measures from: a station found by name, your location, a typed position, or the chosen station
let place = { kind: "place" };
const placeName = () => (place.kind === "match" ? place.match.name.split(",")[0] : place.kind === "you" ? "your location"
  : place.kind === "station" ? place.name.split(",")[0] : "the place");

{
  const here = $("st-here");
  const busyHere = (on) => here.setAttribute("aria-busy", String(on));
  here.addEventListener("click", () => {
    if (here.getAttribute("aria-busy") === "true") return;
    if (!navigator.geolocation) { say("st-status", "This browser can't share your location. Search by name, or type the latitude and longitude.", "bad"); return; }
    busyHere(true);
    say("st-status", "Asking your browser for your location…");
    navigator.geolocation.getCurrentPosition(async (p) => {
      $("st-lat").value = p.coords.latitude.toFixed(3);
      $("st-lon").value = p.coords.longitude.toFixed(3);
      place = { kind: "you" };
      await find();
      busyHere(false);
    }, (err) => {
      busyHere(false);
      say("st-status", `${err.code === 1 ? "Your browser didn't share your location" : "Your location couldn't be found"}. Search by name, or type the latitude and longitude.`, "bad");
    }, { timeout: 15000 });
  });
}

$("st-find").addEventListener("click", () => { place = { kind: "place" }; find(); });

// ---- by name: NOAA's station names (no towns), then what is near the match ----

let listsLoaded = false;
let states = new Map();      // a tide station's state, by id

async function lists() {
  if (!listsLoaded) {
    say("st-status", "Getting the station list…");
    if (!(await noaa.index())) say("st-status", "This site's station list couldn't be loaded, so NOAA's own is being downloaded (about 6 MB, once)…");
  }
  const out = await Promise.all([noaa.tideListing(), noaa.currentListing()]);
  listsLoaded = true;
  if (!states.size) states = new Map(out[0].map((s) => [s.id, s.state || ""]));
  return out;
}

$("st-q").addEventListener("focus", () => { noaa.index(); }, { once: true });      // ready by the time the name is typed

$("st-search-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = $("st-q").value.trim();
  const words = q.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (!words.length) { say("st-status", "Type part of a NOAA station's name: a harbour, point, bay or channel.", "bad"); return; }
  $("st-search").disabled = true;
  let tides, currents;
  try {
    [tides, currents] = await lists();
  } catch (err) {
    say("st-status", err.message, "bad");
    return;
  } finally {
    $("st-search").disabled = false;
  }
  say("st-status", "");
  const hit = (s) => words.every((w) => s.name.toLowerCase().includes(w) || (s.state || "").toLowerCase() === w);
  const seen = new Set();
  const matches = [
    ...tides.filter(hit).map((s) => ({ id: s.id, name: s.name, state: s.state || "", lat: +s.lat, lon: +s.lng, tide: true, unusable: !!s.unusable })),
    ...currents.filter(hit).filter((s) => !seen.has(s.id) && seen.add(s.id))
      .map((s) => ({ id: s.id, name: s.name, state: "", lat: +s.lat, lon: +s.lng, tide: false })),
  ];
  if (!matches.length) {
    $("st-list").hidden = true;
    say("st-status", `No NOAA station is named like "${q}". NOAA's lists name harbours, points and channels, not towns: try the harbour, or a bigger place nearby, or use your location.`, "bad");
    return;
  }
  if (matches.length === 1) { goToMatch(matches[0]); return; }
  showMatches(matches);
});

/** Several stations match: list them, to choose one to look around. */
function showMatches(matches) {
  const shown = matches.slice(0, 12);
  $("st-list-h").textContent = `${matches.length} stations match${matches.length > shown.length ? `; the first ${shown.length}` : ""}. Choose one to see what is near it.`;
  $("st-rows").replaceChildren(...shown.map((m) => stationRow(m, m.tide, `${m.tide ? "Tide" : "Current"} · ${m.state ? `${m.state} · ` : ""}NOAA ${m.id}${m.unusable ? " · can't be used" : ""}`,
    el("button", { type: "button", class: "tool", "aria-label": `Show ${m.name} and the stations near it`, onclick: () => goToMatch(m) }, "Show"))));
  $("st-list").hidden = false;
}

async function goToMatch(m) {
  const had = $("st-list").contains(document.activeElement);
  place = { kind: "match", match: m };
  $("st-lat").value = m.lat.toFixed(3);
  $("st-lon").value = m.lon.toFixed(3);
  await find();
  if (had) (choice.tide ? $("tide-open") : $("st-q")).focus();
}

function stationRow(s, isTide, sub, button, marked = false) {
  return el("div", { class: `srow${marked ? " chosen" : ""}` },
    el("span", { class: `mk${isTide ? "" : " c"}`, "aria-hidden": "true" }),
    el("span", {}, el("b", {}, s.name), el("small", {}, sub)),
    button);
}

const WINDS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
/** "2.7 miles northeast of Anacortes", from where the search was made. */
function whereabouts(s) {
  if (s.miles == null || !found) return "";
  if (place.kind === "match" && place.match.id === s.id) return "the station you searched for";
  if (s.miles < 0.05) return place.kind === "station" ? "" : `at ${placeName()}`;
  const dx = (s.lon - found.site.lon) * Math.cos((found.site.lat * Math.PI) / 180), dy = s.lat - found.site.lat;
  const wind = WINDS[(Math.round(Math.atan2(dx, dy) / (Math.PI / 4)) + 8) % 8];
  return `${s.miles < 10 ? s.miles.toFixed(1) : Math.round(s.miles)} miles ${wind} of ${placeName()}`;
}
const tideSub = (s) => [whereabouts(s), s.kind === "harmonic" ? "harmonic" : s.kind ? `subordinate${s.referenceName ? `, from ${s.referenceName}` : ""}` : "",
  states.get(s.id) || "", `NOAA ${s.id}`].filter(Boolean).join(" · ");
const currentSub = (s) => [whereabouts(s), s.kind === "subordinate" || s.kind === "harmonic" ? s.kind : "", `NOAA ${s.id}`].filter(Boolean).join(" · ");

/** Everything the person can pick from, as it stands: the two groups and the map. */
function drawStations() {
  drawPick();
  if (found) drawMap();
}

/** The picks, rolled up into a row each, and the list under it while it's open. */
function drawPick() {
  $("st-finder").hidden = !found && !choice.tide;
  $("st-map-part").hidden = !found;
  const t = tideOf(choice.tide);
  if (!choice.tide) open.tide = true;
  $("tide-row").hidden = !choice.tide;
  $("tide-name").textContent = t?.name ?? choice.tide ?? "";
  $("tide-sub").textContent = t ? tideSub(t) : "";
  $("tide-open").setAttribute("aria-expanded", String(open.tide));
  $("tide-list").hidden = !open.tide || !found;
  if (found && open.tide) {
    $("tide-list").replaceChildren(...found.tide.filter((s) => !s.unsupported || s.id === choice.tide).map((s) => stationRow(s, true, tideSub(s), useButton(s, true), s.id === choice.tide)));
  }
  // the current: off until it's asked for
  const c = currentOf(choice.current), near = found?.usable ?? [];
  const offer = choice.curOn || near.length > 0 || !found || !!choice.current;
  $("cur-label").hidden = !offer;
  $("cur-on").checked = choice.curOn;
  $("cur-near").textContent = choice.curOn ? "" : c ? c.name
    : near.length ? `${near.length} station${near.length === 1 ? "" : "s"} within ${NEAR} miles, nearest ${near[0].name}, ${near[0].miles.toFixed(1)} miles` : "";
  $("cur-none").hidden = offer;
  $("cur-none").textContent = `No current station the clock can use within ${NEAR} miles, so the clock shows the tide only.`;
  if (!choice.current) open.cur = true;
  $("cur-row").hidden = !choice.curOn;
  $("cur-row").classList.toggle("chosen", !!choice.current);
  $("cur-name").textContent = choice.current ? c?.name ?? choice.current : "None picked yet";
  $("cur-sub").textContent = choice.current ? (c ? currentSub(c) : "") : "Pick one from the list or the map. Until you do, the clock gets the tide only.";
  $("cur-open").hidden = !choice.current;
  $("cur-open").setAttribute("aria-expanded", String(open.cur));
  const bins = c?.bins ?? [], bad = c?.badBins ?? [];
  $("cur-bin-f").hidden = !choice.current || !bins.length;
  $("cur-bin").replaceChildren(...bins.map((b) => el("option", { value: b.bin, selected: b.bin === choice.bin }, depthText(b))),
    ...bad.map((b) => el("option", { value: b.bin, disabled: true, selected: b.bin === choice.bin }, `${depthText(b)}: can't be used`)));
  $("cur-bin").disabled = bins.length + bad.length < 2;
  $("cur-list").hidden = !choice.curOn || !open.cur || !found;
  if (found && choice.curOn && open.cur) {
    $("cur-list").replaceChildren(...found.current.filter((s) => !s.unsupported)
      .map((s) => stationRow(s, false, currentSub(s), useButton(s, false), s.id === choice.current)));
  }
  for (const k of document.querySelectorAll(".key .cur")) k.hidden = !choice.curOn;
  $("st-key-off").hidden = !found || ![...found.tide, ...(choice.curOn ? found.current : [])].some((s) => s.unsupported);
  updateButtons();
}

function useButton(s, isTide) {
  const marked = s.id === (isTide ? choice.tide : choice.current);
  return el("button", { type: "button", class: "tool", "aria-label": marked ? `${s.name}: chosen. Roll up the list` : `Use ${s.name} as the ${isTide ? "tide" : "current"} station`,
    onclick: () => (isTide ? chooseTide(s) : chooseCurrent(s)) }, marked ? "Chosen" : "Use");
}

/** A pick rolls its list up, and the focus goes to the row it became (never lost with the list or the marker). */
function picked(button) {
  const at = document.activeElement;
  const had = at === document.body || $("st-finder").contains(at), keyboard = !!at.matches?.(":focus-visible");
  drawStations();
  if (had) $(button).focus({ preventScroll: !keyboard });
  choiceChanged();
}
function chooseTide(s) {
  if (s.unsupported) return;
  Object.assign(choice, { tide: s.id, byHand: true, adopted: false });
  open.tide = false;
  picked("tide-open");
}
function chooseCurrent(s) {
  if (s.unsupported) return;
  if (choice.current !== s.id) choice.bin = s.bins[0].bin;
  Object.assign(choice, { current: s.id, curOn: true, adopted: false });
  open.cur = false;
  picked("cur-open");
}
async function unroll(which) {
  open[which] = !open[which];
  if (open[which] && !found) await lookAround();
  drawPick();
}
$("tide-open").addEventListener("click", () => unroll("tide"));
$("cur-open").addEventListener("click", () => unroll("cur"));
$("cur-on").addEventListener("change", async (e) => {
  choice.curOn = e.target.checked;
  choice.adopted = false;
  open.cur = !choice.current;
  if (choice.curOn && !found) await lookAround();
  drawStations();
  choiceChanged();
});
$("cur-bin").addEventListener("change", (e) => { choice.bin = +e.target.value; choice.adopted = false; drawPick(); choiceChanged(); });
for (const id of ["st-offset", "st-factor"]) $(id).addEventListener("input", () => { choice.adopted = false; choiceChanged(600); });

/**
 * The stations around the position typed, found or dragged to. keep: the map was only moved, so picks
 * still on it stay. A search picks the nearest tide station (or the one searched for), and says so
 * when that replaces one picked by hand. A current station is never picked for anyone.
 */
async function find(keep = false) {
  if (!keep) mapZoom = 1;
  const lat = parseFloat($("st-lat").value), lon = parseFloat($("st-lon").value);
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) { say("st-status", "Latitude is -90 to 90 and longitude -180 to 180.", "bad"); return; }
  $("st-find").disabled = true;
  let all;
  try {
    await lists();
    all = await search(noaa, lat, lon, 600);
  } catch (err) {
    say("st-status", err.message, "bad");
    return;
  } finally {
    $("st-find").disabled = false;
  }
  const was = tideOf(choice.tide), wasCur = currentOf(choice.current);
  found = around(all);
  $("st-list").hidden = true;
  let note = "";
  const nearest = found.tide.find((s) => !s.unsupported);
  if (!(keep && found.tide.some((s) => s.id === choice.tide))) {
    const asked = place.kind === "match" && place.match.tide ? tideOf(place.match.id) : null;
    const now = asked && !asked.unsupported ? asked.id : PICK_NEAREST ? nearest?.id ?? null : null;
    if (asked?.unsupported) note = `${asked.name} can't be used: ${asked.unsupported}.${now ? ` ${nearest.name}, the nearest that can, is picked.` : ""}`;
    if ((choice.byHand || choice.adopted) && was && now !== choice.tide) {
      const whose = choice.adopted ? "The clock's tide station" : "The tide station you picked";
      note = now ? `${note ? `${note} ` : ""}${whose}, ${was.name}, is replaced by ${tideOf(now).name}, the nearest to ${placeName()}. Pick again if that isn't right.`
        : `${note ? `${note} ` : ""}${whose}, ${was.name}, isn't near ${placeName()}: pick another.`;
    }
    Object.assign(choice, { tide: now, byHand: false, adopted: false });
    open.tide = !now;
  }
  if (choice.current && !found.current.some((c) => c.id === choice.current)) {
    if (choice.curOn && wasCur) note += `${note ? " " : ""}${wasCur.name} is no longer near, so no current station is picked.`;
    Object.assign(choice, { current: null, bin: null });
  }
  // a current station searched for by name: worth showing, for the person to pick
  if (place.kind === "match" && !place.match.tide) choice.curOn = true;
  if (choice.curOn && !choice.current && !found.usable.length) choice.curOn = false;
  open.cur = !choice.current;
  if (nearest?.miles > 60) say("st-status", `The nearest tide station the clock can use is ${Math.round(nearest.miles)} miles away. NOAA's stations cover the US coasts and islands.`, "bad");
  else say("st-status", note, "", !!note);
  drawStations();
  choiceChanged();
}
/** The nearest dozen the clock can use, and up to a dozen among them that it can't (grey on the map). */
function nearestOf(list) {
  const ok = list.filter((s) => !s.unsupported).slice(0, 12), reach = ok.length ? ok[ok.length - 1].miles : Infinity;
  const not = list.filter((s) => s.unsupported && s.miles <= reach).slice(0, 12);
  return [...ok, ...not].sort((a, b) => a.miles - b.miles);
}
/** The stations to show from a search, and the currents near enough to offer. */
const around = (all) => ({ site: all.site, tide: nearestOf(all.tide), current: nearestOf(all.current),
  usable: all.current.filter((c) => !c.unsupported && c.miles <= NEAR) });

/** NOAA's lists around the station that's chosen already (the clock's, a file's or a link's), the picks kept. */
async function lookAround() {
  if (!choice.tide) return false;
  try {
    await lists();
    await noaa.need(choice.tide, choice.current);      // one this site doesn't have: NOAA may
    const t = (await noaa.tideListing()).find((s) => s.id === choice.tide);
    if (!t) throw new Error(`NOAA doesn't list tide station ${choice.tide}`);
    $("st-lat").value = (+t.lat).toFixed(3);
    $("st-lon").value = (+t.lng).toFixed(3);
    place = { kind: "station", name: t.name };
    const all = await search(noaa, +t.lat, +t.lng, 100000);
    found = around(all);
    if (!found.tide.some((s) => s.id === choice.tide)) found.tide.unshift(all.tide.find((s) => s.id === choice.tide));
    const far = choice.current && !found.current.some((c) => c.id === choice.current) && all.current.find((c) => c.id === choice.current);
    if (far) found.current.push(far);
    mapZoom = 1;
    say("st-status", "");
    drawStations();
    return true;
  } catch (err) {
    say("st-status", err.message, "bad");
    return false;
  }
}

/** The clock's own station is the choice until the person makes one. */
function adoptStation(i, inf = null) {
  if (choice.tide && !choice.adopted) { drawPick(); return; }
  if (i.builtIn) { if (choice.adopted) clearChoice(); return; }
  if (inf) know(inf);
  Object.assign(choice, { tide: i.station, current: i.current, bin: i.bin ?? null, curOn: !!i.current, byHand: false, adopted: true });
  $("st-offset").value = String(i.offset ?? 0);
  $("st-factor").value = String(i.factor ?? 1);
  open.tide = open.cur = false;
  drawStations();
}
/** A station file's names, for the rows before NOAA's lists are here. */
function know(inf) {
  known.set(inf.tide.id, { id: inf.tide.id, name: inf.tide.name, kind: inf.tide.kind });
  if (inf.current) known.set(inf.current.id, { id: inf.current.id, name: inf.current.name, kind: inf.current.kind, bins: [{ bin: inf.current.bin, depth_ft: null }] });
}
function clearChoice() {
  Object.assign(choice, { tide: null, current: null, bin: null, curOn: false, byHand: false, adopted: false });
  $("st-offset").value = "0";
  $("st-factor").value = "1.00";
  drawStations();
}
/** What's chosen is what the clock has, to the depth and the adjustment. */
function sameAsClock() {
  const i = lastInfo, at = spot();
  return !!clock && !!i && !i.builtIn && i.station === choice.tide && (i.current ?? null) === theCurrent()
    && (!theCurrent() || i.bin === choice.bin) && (i.offset ?? 0) === at.offset && Math.abs((i.factor ?? 1) - at.factor) < 0.0006;
}
/** A station is chosen (or a file opened) here that no clock has. */
const stationNotSent = () => (choice.tide ? !sameAsClock() || (stationPending() && !!built.opened && built.key === choiceKey()) : false);

/** The station choice goes: back to the clock's own, or to none. */
async function dropStation() {
  clearTimeout(soon);
  soon = 0;
  making = null;
  $("st-progress").hidden = true;
  clearChoice();
  say("st-build-status", "");
  if (stationPending()) await dropBuilt();
  else if (clock && lastInfo) { following = ""; await followClock(lastInfo); }
  linkDone();
  updateButtons();
}
$("st-drop").addEventListener("click", async () => {
  await dropStation();
  (choice.tide ? $("tide-open") : $("st-q")).focus();
});

// ---- a station that came in a link: shown, and chosen; it waits for Save like any other choice ----

async function showLinkStation(st) {
  $("st-link").hidden = false;
  $("st-link-go").hidden = true;
  if (st.bad) {
    $("st-link-text").textContent = "The link names a station in a way this page can't read, so nothing was chosen from it. Search for the station below.";
    return;
  }
  const extras = [st.offset ? `${st.offset > 0 ? "+" : "−"}${Math.abs(st.offset)} min` : "", st.factor !== 1 ? `heights × ${st.factor}` : ""].filter(Boolean).join(", ");
  const ids = `tide station ${st.tide}${st.current ? ` and current station ${st.current}` : ", no current station"}${extras ? ` (${extras})` : ""}`;
  $("st-link-text").textContent = `The link brought ${ids}. Looking it up…`;
  Object.assign(choice, { tide: st.tide, current: st.current, bin: st.bin, curOn: !!st.current, byHand: true, adopted: false });
  $("st-offset").value = String(st.offset);
  $("st-factor").value = String(st.factor);
  if (!(await lookAround())) {
    const why = $("st-status").textContent || "NOAA couldn't be reached";
    clearChoice();
    say("st-status", "");
    $("st-link-text").textContent = `The link brought ${ids}, but it couldn't be looked up: ${why.replace(/\.$/, "")}.`;
    $("st-link-go").hidden = false;
    $("st-link-go").onclick = () => showLinkStation(st);
    return;
  }
  const t = tideOf(st.tide), cAny = found.current.find((x) => x.id === st.current), c = cAny?.unsupported ? null : cAny;
  if (t.unsupported) {
    clearChoice();
    $("st-link-text").textContent = `The link brought ${t.name}, which can't be used: ${t.unsupported}. Nothing was chosen: pick another station below.`;
    return;
  }
  let note = "";
  if (st.current && !c) {
    note = cAny ? ` Its current station, ${cAny.name}, can't be used (${cAny.unsupported}), so none is picked.`
      : ` NOAA has no predictions for current station ${st.current}, so none is picked.`;
    Object.assign(choice, { current: null, bin: null, curOn: false });
  } else if (c && !c.bins.some((b) => b.bin === st.bin)) {
    choice.bin = c.bins[0].bin;
    if (st.bin != null) note = ` ${c.badBins.some((b) => b.bin === st.bin) ? `Depth bin ${st.bin} there can't be used` : `NOAA doesn't list depth bin ${st.bin} there`}, so its first depth is picked.`;
  }
  open.tide = false;
  open.cur = !choice.current;
  drawStations();
  choiceChanged();
  $("st-link-text").textContent = `The link brought ${t.name}${c ? ` with ${c.name}` : ", no current station"}${extras ? ` (${extras})` : ""}. `
    + `It's chosen below${phone ? ", and goes with the link you copy here." : ", and goes to the clock when you press Save."}${note}`;
}
/** The link's message is done with once its station is sent or put aside. */
function linkDone() { $("st-link").hidden = true; linkUsed(); }
$("st-link-x").addEventListener("click", () => { linkDone(); $("st-q").focus(); });

const depthText = (b) => (b.depth_ft == null ? `bin ${b.bin}` : `${b.depth_ft} ft deep (bin ${b.bin})`);

/** "Adjust for your exact spot", as the station builder takes it. */
function spot() {
  const f = parseFloat($("st-factor").value);
  return { offset: Math.round(+$("st-offset").value || 0), factor: Number.isFinite(f) ? f : 1 };
}
const choiceKey = () => JSON.stringify([choice.tide, theCurrent(), theCurrent() ? choice.bin : null, spot()]);

let soon = 0;                // a build that waits for the typing to end
/**
 * Another station, depth, shift or factor: its file is built straight away and goes on the preview.
 * The clock's own again: the preview goes back to it.
 */
function choiceChanged(wait = 0) {
  updateButtons();
  if (saving) return;                         // looked at again when that's done
  clearTimeout(soon);
  soon = 0;
  const key = choiceKey();
  if (making ? making.key === key : built?.key === key && (built.sent || built.check)) return;
  making = null;
  $("st-progress").hidden = true;
  if (!stationNotSent()) {
    say("st-build-status", "");
    if (stationPending()) dropBuilt();
    updateButtons();
    return;
  }
  if (wait) soon = setTimeout(make, wait); else make();
  updateButtons();
}

// what changes the preview's station happens one at a time, in order
let stage = Promise.resolve();
const onStage = (fn) => { const p = stage.then(fn); stage = p.catch(() => {}); return p; };

/** Puts the built (or opened) file aside: its ticked rows come off, and the preview goes back to the clock's station. */
function dropBuilt() {
  const was = built;
  built = null;
  $("st-result").hidden = true;
  updateButtons();
  return onStage(async () => {
    if (was?.sent) return;
    for (const k of WITH) if (withRows[k]?.on) await setWith(k, false);
    if (built) return;                       // another came meanwhile
    following = "";
    if (clock && lastInfo) await followClock(lastInfo);
    else {
      previewPack = null;
      await previewStation(sampleBlob);
      setPreviewName(samplePack);
    }
    updateButtons();
  });
}

// ---- the map's tooltip -------------------------------------------------------

function tipLines(s, isTide) {
  const lines = [[s.name, "tt"], [`${isTide ? "Tide" : "Current"} station ${s.id} · ${s.miles} mi from the place`, ""]];
  if (isTide) {
    lines.push([s.kind === "harmonic"
      ? "Harmonic: predicted from NOAA's own constants for this spot."
      : `Subordinate: predicted from ${s.referenceName || s.reference} (${s.reference}) with NOAA's time and height corrections.`, ""]);
    if (s.unsupported) lines.push([`Can't be used: ${s.unsupported}.`, "off"]);
    else lines.push([s.id === choice.tide ? "Chosen." : "Click to choose it.", "act"]);
  } else {
    if (s.kind === "harmonic" && s.bins.length) lines.push([`Depths: ${s.bins.map(depthText).join(", ")}.`, ""]);
    else if (s.kind === "harmonic") lines.push(["Harmonic: predicted from NOAA's own constants for this spot.", ""]);
    else if (s.kind === "subordinate") lines.push([`Subordinate: predicted from ${s.referenceName ?? "another current station"}, with NOAA's time and speed corrections.`, ""]);
    else lines.push(["NOAA lists no constants or reference station for it, so it can't be predicted.", "off"]);
    if (s.unsupported && s.kind !== "none") lines.push([`Can't be used: ${s.unsupported}.`, "off"]);
    if (!s.unsupported) lines.push([s.id === choice.current ? "Chosen." : "Click to choose it.", "act"]);
  }
  return lines;
}

function showTip(marker, s, isTide) {
  const tip = $("st-tip");
  const fill = () => tip.replaceChildren(...tipLines(s, isTide).map(([t, cls]) => el("span", { class: cls }, t)));
  fill();
  // a subordinate current's reference, when the lists are NOAA's own: one small request, the first time
  if (!isTide && s.kind === "subordinate" && s.referenceName === undefined) {
    s.referenceName = null;
    noaa.currentOffsets(s.id, (s.bins[0] ?? s.badBins[0]).bin).then(async (o) => {
      const ref = (await noaa.currentListing()).find((x) => x.id === o.refStationId);
      s.referenceName = ref ? `${ref.name} (${ref.id})` : o.refStationId || null;
      if (!tip.hidden && tip.dataset.id === s.id) fill();
    }).catch(() => {});
  }
  tip.dataset.id = s.id;
  tip.hidden = false;
  const box = $("st-mapwrap").getBoundingClientRect(), m = marker.getBoundingClientRect();
  const x = m.left + m.width / 2 - box.left, y = m.top - box.top;
  tip.style.left = `${Math.max(4, Math.min(box.width - tip.offsetWidth - 4, x - tip.offsetWidth / 2))}px`;
  tip.style.top = `${y - tip.offsetHeight - 8 < 0 ? m.bottom - box.top + 8 : y - tip.offsetHeight - 8}px`;
}
const hideTip = () => { $("st-tip").hidden = true; };

// ---- the map ------------------------------------------------------------------

let mapDraw = 0;             // the latest drawMap, so a slow land load can't paint an old map
let mapScale = 1;            // map units per mile
let mapZoom = 1;             // 1: the stations fill the map; more is closer

// the map's half-width in its own units (the svg's viewBox); a marker or label
// of n units is about n screen pixels at the map's full size
const MAP_R = 260;

function drawMap() {
  const svg = $("st-map");
  const token = ++mapDraw;
  const { lat, lon } = found.site;
  const k = Math.cos((lat * Math.PI) / 180);
  const shown = choice.curOn ? found.current : [];        // no current stations on the map until they're asked for
  const pts = [...found.tide, ...shown];
  const far = Math.max(2, ...pts.map((s) => s.miles));
  const scale = (MAP_R * 0.94 / far) * mapZoom;
  mapScale = scale;
  const reach = MAP_R / scale;                                   // miles from the middle to the edge
  const xy = (s) => [((s.lon - lon) * k * 69.17) * scale, -((s.lat - lat) * 69.17) * scale];
  const NS = "http://www.w3.org/2000/svg";
  const node = (tag, attrs, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [a, v] of Object.entries(attrs)) n.setAttribute(a, v);
    if (text) n.textContent = text;
    return n;
  };
  const box = svg.getBoundingClientRect();       // wider than it's tall: the land goes on to the edges
  const px = box.height ? (2 * MAP_R) / Math.min(box.width, box.height) : 1;      // map units in a screen pixel
  const g = node("g", { id: "st-map-g" });
  const step = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500].find((s) => reach / s <= 4) || 1000;
  for (let r = step; r <= reach * 1.05; r += step) {
    g.append(node("circle", { class: "ring", r: r * scale }));
    g.append(node("text", { class: "ringlabel", x: 3 * px, y: -r * scale - 3 * px, style: `font-size:${9 * px}px` }, `${r} mi`));
  }
  g.append(node("path", { class: "site", d: `M${-7 * px} 0H${7 * px}M0 ${-7 * px}V${7 * px}` }));
  const marker = (n, s, isTide, choose) => {
    n.setAttribute("tabindex", "0");
    n.setAttribute("role", "button");
    n.dataset.id = s.id;
    n.setAttribute("aria-label", `${isTide ? "Tide" : "Current"}: ${s.name}, ${s.miles} miles${s.unsupported ? `, can't be used: ${s.unsupported}` : s.id === (isTide ? choice.tide : choice.current) ? ", chosen" : ""}`);
    n.addEventListener("pointerenter", () => showTip(n, s, isTide));
    n.addEventListener("pointerleave", hideTip);
    n.addEventListener("focus", () => showTip(n, s, isTide));
    n.addEventListener("blur", hideTip);
    n.addEventListener("click", () => { if (!dragMoved) { choose(s); } });
    n.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(s); } });
    g.append(n);
  };
  for (const s of found.tide) {
    const [x, y] = xy(s);
    const sel = s.id === choice.tide;
    marker(node("circle", { class: `t${sel ? " sel" : ""}${s.unsupported ? " off" : ""}`, cx: x, cy: y, r: (sel ? 8 : 6) * px }), s, true, chooseTide);
  }
  for (const s of shown) {
    const [x, y] = xy(s);
    const sel = s.id === choice.current, r = (sel ? 9 : 7) * px;
    marker(node("path", { class: `c${sel ? " sel" : ""}${s.unsupported ? " off" : ""}`,
      d: `M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z` }), s, false, chooseCurrent);
  }
  svg.replaceChildren(g);
  hideTip();

  // the land under it all, when its files arrive (OpenStreetMap, from this site)
  const project = (la, lo) => xy({ lat: la, lon: lo });
  landPath({ lat, lon, miles: reach * Math.max(1, Math.min(3, box.width / (box.height || 1))), project }).then((d) => {
    if (token !== mapDraw || !d) return;
    g.prepend(node("path", { class: "land", d }));
  }).catch(() => { /* no land: the stations still show */ });
}

// zoom: the buttons, and a trackpad's pinch; the land's detail follows how far the map reaches
function zoomMap(f) {
  const z = Math.max(0.25, Math.min(24, f === 0 ? 1 : mapZoom * f));
  if (z === mapZoom || !found) return;
  mapZoom = z;
  drawMap();
}
$("st-zoom-in").addEventListener("click", () => zoomMap(2));
$("st-zoom-out").addEventListener("click", () => zoomMap(0.5));
$("st-zoom-fit").addEventListener("click", () => zoomMap(0));
{
  // A pinch on a trackpad comes as a wheel with ctrlKey: that zooms the map, not the page. A plain
  // wheel or a two-finger scroll is the page's, so the map never stops it.
  let pinch = 0;
  $("st-map").addEventListener("wheel", (e) => {
    if (!e.ctrlKey || !found) return;
    e.preventDefault();
    pinch += e.deltaY;
    if (Math.abs(pinch) < 20) return;
    zoomMap(pinch < 0 ? 1.5 : 1 / 1.5);
    pinch = 0;
  }, { passive: false });
}

// drag the map to look somewhere else: the stations are found again around its new middle
let dragFrom = null, dragMoved = false;
{
  const svg = $("st-map");
  const units = () => { const r = svg.getBoundingClientRect(); return (2 * MAP_R) / Math.min(r.width, r.height); };     // map units per screen pixel
  svg.addEventListener("pointerdown", (e) => {
    if (!found || e.button !== 0) return;
    dragFrom = { x: e.clientX, y: e.clientY, id: e.pointerId };
    dragMoved = false;
  });
  svg.addEventListener("pointermove", (e) => {
    if (!dragFrom || e.pointerId !== dragFrom.id) return;
    const dx = (e.clientX - dragFrom.x) * units(), dy = (e.clientY - dragFrom.y) * units();
    if (!dragMoved && Math.hypot(dx, dy) < 4) return;
    if (!dragMoved) { dragMoved = true; svg.setPointerCapture(e.pointerId); svg.classList.add("dragging"); hideTip(); }
    $("st-map-g")?.setAttribute("transform", `translate(${dx} ${dy})`);
  });
  const end = (e, cancelled = false) => {
    if (!dragFrom || e.pointerId !== dragFrom.id) return;
    const moved = dragMoved;
    const dx = (e.clientX - dragFrom.x) * units(), dy = (e.clientY - dragFrom.y) * units();
    dragFrom = null;
    svg.classList.remove("dragging");
    setTimeout(() => { dragMoved = false; }, 0);
    if (cancelled) { $("st-map-g")?.removeAttribute("transform"); return; }     // the browser took it, to scroll the page
    if (!moved) return;
    const { lat, lon } = found.site;
    const k = Math.cos((lat * Math.PI) / 180);
    const nlat = Math.max(-89, Math.min(89, lat + dy / mapScale / 69.17));
    let nlon = lon - dx / mapScale / (69.17 * k);
    nlon = ((nlon + 540) % 360) - 180;
    $("st-lat").value = nlat.toFixed(3);
    $("st-lon").value = nlon.toFixed(3);
    place = { kind: "place" };
    find(true);
  };
  svg.addEventListener("pointerup", (e) => end(e));
  svg.addEventListener("pointercancel", (e) => end(e, true));
}

class Stopped extends Error {}
let making = null;           // the build going on: {key, slow}; another choice, or Cancel, puts null or another here

/**
 * Builds the chosen stations' file and puts it on the preview. From this site's data that takes a moment and
 * the check is already made; for what NOAA has to answer it takes longer, says how far it is, and can be stopped.
 */
async function make() {
  clearTimeout(soon);
  soon = 0;
  if (!choice.tide) return;
  const first = Math.min(new Date().getUTCFullYear(), LAST_YEAR), last = LAST_YEAR;
  const { offset, factor } = spot(), key = choiceKey(), job = { key, slow: false };
  const go = () => { if (making !== job) throw new Stopped(); };
  const progress = (m) => { go(); if (job.slow) say("st-build-status", `${m}…`); job.m = m; };
  let done;
  job.done = new Promise((ok) => { done = ok; });
  making = job;
  say("st-build-status", "");
  $("st-result").hidden = true;
  updateButtons();
  const slow = setTimeout(() => {
    if (making !== job) return;
    job.slow = true;
    $("st-progress").hidden = false;
    if (job.m) say("st-build-status", `${job.m}…`);
    updateButtons();
  }, 700);
  try {
    if (Math.abs(offset) > 720 || factor < 0.1 || factor > 5) {
      throw new Error("Adjust for your exact spot: the shift is at most 720 minutes either way, and the factor 0.1 to 5.");
    }
    const cur = theCurrent(), bin = cur ? choice.bin : null;
    await noaa.need(choice.tide, cur);
    go();
    const out = await build(noaa, { tide: choice.tide, current: cur, bin, first, last, siteOffsetMin: offset, siteFactor: factor, progress });
    go();
    await useFile(out.blob, key, { go, progress });
  } catch (err) {
    if (err instanceof Stopped || making !== job) return;
    if (stationPending() && built.key !== key) await dropBuilt();
    say("st-build-status", err.message, "bad");
  } finally {
    clearTimeout(slow);
    if (making === job || !making) $("st-progress").hidden = true;
    if (making === job) making = null;
    done();
    updateButtons();
  }
}
$("st-again").addEventListener("click", () => {
  if (!making) { make(); return; }
  making = null;
  $("st-progress").hidden = true;
  if (stationPending() && !built.check) built.check = { passed: false, error: "The check was stopped, so this station won't be sent." };
  if (built?.check?.error) showCheck();
  say("st-build-status", "Stopped. The station isn't checked, so Save leaves it out.");
  updateButtons();
});

$("st-file").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  if (f.size > 16384) { say("st-status", "That file is too big to be a station file.", "bad"); return; }
  const job = { key: "", slow: true, done: Promise.resolve() };
  try {
    $("st-progress").hidden = false;
    const blob = new Uint8Array(await f.arrayBuffer());
    if (!packInfo(blob).crc_ok) throw new Error("This station file is damaged (its checksum doesn't match).");
    // the file is the choice now: its stations, depth and adjustment
    const i = packInfo(blob);
    know(i);
    Object.assign(choice, { tide: i.tide.id, current: i.current?.id ?? null, bin: i.current?.bin ?? null, curOn: !!i.current, byHand: true, adopted: false });
    $("st-offset").value = String(i.site.offset_min);
    $("st-factor").value = String(i.site.height_factor);
    open.tide = open.cur = false;
    clearTimeout(soon);
    soon = 0;
    making = job;
    job.key = choiceKey();
    drawStations();
    const go = () => { if (making !== job) throw new Stopped(); };
    await useFile(blob, job.key, { go, opened: true, progress: (m) => { go(); say("st-build-status", `${m}…`); } });
  } catch (err) {
    if (!(err instanceof Stopped)) say("st-status", err.message, "bad");
  } finally {
    if (making === job) making = null;
    if (!making) $("st-progress").hidden = true;
    updateButtons();
  }
});

/**
 * The station's lowest low and highest high, as the clock predicts them, over
 * the next 19 years (a full 18.6-year lunar nodal cycle) or to the file's last
 * year: about 27,000 highs and lows, a fifth of a second.
 */
function predictedRange(blob, inf) {
  if (core.pack.load(blob)) return null;
  const now = Math.floor(Date.now() / 1000);
  const end = Math.min(now + Math.round(19 * 365.25 * 86400), Date.UTC(inf.years[1] + 1, 0, 1) / 1000);
  let lo = Infinity, hi = -Infinity;
  for (let t = now, e; (e = core.pack.event(t)) && e.t <= end; t = e.t) {
    if (e.high) hi = Math.max(hi, e.ft); else lo = Math.min(lo, e.ft);
  }
  return Number.isFinite(lo) && Number.isFinite(hi) ? { lo, hi } : null;
}

// ---- what a station brings with it: height range, location, time zone ----------------

// Each row: the settings it sets, the preview's values it replaced, and whether it's ticked.
// Ticked rows show on the preview at once and go to the clock with the station file.
let withRows = {};
const WITH = ["range", "place", "zone"];

/** The tide station's place and standard time from the station list, or null if it can't be had. */
async function stationMeta(id) {
  try {
    await noaa.need(id);
    const s = (await noaa.tideListing()).find((x) => x.id === id);
    return s ? { lat: +s.lat, lon: +s.lng, std: s.timezonecorr == null ? null : +s.timezonecorr } : null;
  } catch {
    return null;
  }
}

/** Only the settings the preview changes on screen, as a change to put back. */
const pick = (keys) => Object.fromEntries(keys.map((k) => [k, settingsNow[k]]));

async function previewSet(change) {
  try {
    await sim.set(change);
  } catch (err) {
    say("cfg-status", `${Object.keys(change).join(" and ")}: ${err.message}`, "bad");
  }
  const before = settingsNow;
  fillForm(await sim.get());
  showChange(change, before);
}

/** Ticks or unticks one row: the preview takes its settings, or gets back what it had. */
async function setWith(key, on) {
  const row = withRows[key];
  if (!row?.change || row.on === on) return;
  row.on = on;
  if (on) {
    row.before = pick(Object.keys(row.change));
    await previewSet(row.change);
  } else if (row.before) {
    await previewSet(row.before);
  }
  if (key === "range") $("cfg-range-note").textContent = on ? row.note : RANGE_NOTE;
  $(`st-with-${key}`).checked = on;
}

/** Ticks that haven't gone to a clock, as a change. */
const tickedChange = () => (stationPending() ? withChange() : owed);

/** After the settings on the page were replaced: the ticked rows go on again, or come off if they went to the clock. */
async function retick() {
  for (const k of WITH) {
    const row = withRows[k];
    if (!row?.on) continue;
    if (stationPending()) { row.before = pick(Object.keys(row.change)); await previewSet(row.change); }
    else { row.on = false; $(`st-with-${k}`).checked = false; }
  }
}

/** A setting changed by hand is no longer the station's: its row comes off, and the new value stays. */
function ownTicks(change) {
  for (const k of WITH) {
    const row = withRows[k];
    if (!row?.on || !Object.keys(row.change).some((x) => x in change)) continue;
    row.on = false;
    $(`st-with-${k}`).checked = false;
  }
}

/** The ticked rows' settings, in one change. */
function withChange() {
  return Object.assign({}, ...WITH.map((k) => withRows[k]).filter((r) => r?.on && r.change).map((r) => r.change));
}

// what the person ticked or unticked, for this tide station
let want = {}, wantFor = null;

/** The tide station's position, and this computer's time zone. */
async function placeRows(id, name) {
  const meta = await stationMeta(id);
  const at = meta ? { change: { lat: meta.lat.toFixed(3), lon: meta.lon.toFixed(3) },
    text: `Location: ${meta.lat.toFixed(3)}, ${meta.lon.toFixed(3)}, the tide station's, for sunrise, sunset and the moon` }
    : { change: null, text: "Location: the station list couldn't be reached, so the tide station's position isn't known. Set it under Display → More settings → Location." };
  const offer = offerZone(Intl.DateTimeFormat().resolvedOptions().timeZone, meta ? { name, std: meta.std } : null);
  const zone = offer.zone ? { change: { zone: offer.zone.id }, text: `Time zone: ${offer.zone.name} (${offer.zone.id}), this computer's`, tick: offer.tick }
    : { change: null, text: "Time zone: none to offer" };
  return { place: at, zone, note: offer.note };
}
/** Ticked unless the person said otherwise, or set it by hand before (and it isn't sent): that isn't replaced unasked. */
function ticked(k) {
  const row = withRows[k];
  if (!row.change) return false;
  const keys = k === "range" ? ["min_ft", "max_ft"] : Object.keys(row.change);
  return want[k] ?? (row.tick !== false && !keys.some((x) => chosen.has(x)));
}
function showRows(note) {
  for (const k of WITH) {
    const row = withRows[k];
    row.on = false;
    $(`st-with-${k}`).disabled = !row.change;
    $(`st-with-${k}`).checked = ticked(k);
    $(`st-with-${k}-t`).textContent = row.text;
  }
  $("st-with-note").textContent = note;
  $("st-with-note").hidden = !note;
}

/** What goes with a station file: the graph's height range from its predicted tides, its position and the time zone. */
async function offerWith(blob, inf) {
  if (inf.tide.id !== wantFor) { want = {}; wantFor = inf.tide.id; }
  for (const k of WITH) if (withRows[k]?.on) await setWith(k, false);
  const r = predictedRange(blob, inf);
  let range = { change: null, text: "Graph height range: couldn't be worked out from this file" };
  if (r) {
    let min = Math.floor(r.lo), max = Math.ceil(r.hi);
    if (max - min < 2) max = min + 2;                  // the clock's own minimum spread
    min = Math.max(-20, min); max = Math.min(40, max);
    range = { change: { min_ft: String(min), max_ft: String(max) },
      text: `Graph height range: ${min} to ${max} ft, from its predicted tides (${r.lo.toFixed(1)} to ${r.hi.toFixed(1)} ft over the next 19 years)`,
      note: `Set for ${inf.tide.name}: its predicted tides over the next 19 years run from ${r.lo.toFixed(1)} ft to ${r.hi.toFixed(1)} ft (MLLW), rounded out to ${min} and ${max} ft. You can change them.` };
  }
  const rows = await placeRows(inf.tide.id, inf.tide.name);
  withRows = { range, place: rows.place, zone: rows.zone };
  showRows(rows.note);
  for (const k of WITH) if (ticked(k)) await setWith(k, true);
}

for (const k of WITH) {
  $(`st-with-${k}`).addEventListener("change", async (e) => {
    want[k] = e.target.checked;
    if (stationPending()) await setWith(k, e.target.checked);
  });
}

/**
 * Puts a station file on the preview, with what goes with it, and says how it compares with NOAA: every station
 * here was checked when this site's data was made. A file that isn't exactly what that data gives is checked now.
 * key: the choice it's for. go() throws once it's no longer wanted.
 */
async function useFile(blob, key, { go, progress, opened = false }) {
  const inf = packInfo(blob);
  if (!inf.crc_ok) throw new Error("This station file is damaged (its checksum doesn't match).");
  const mine = { blob, info: inf, check: null, key, sent: false, opened, tried: false };
  await onStage(async () => {
    go();
    built = mine;
    previewPack = { blob, info: inf };
    await previewStation(blob);
    await offerWith(blob, inf);
    if (built === mine) showPending();
  });
  go();
  showSummary();
  $("st-result").hidden = false;
  updateButtons();
  let check;
  try {
    check = await noaa.checkOf(blob) ?? await validate(noaa, core, blob, { progress });
  } catch (err) {
    if (err instanceof Stopped) throw err;
    check = { passed: false, error: `It couldn't be compared with NOAA's predictions, so it won't be sent: ${err.message}` };
  }
  go();
  mine.check = check;
  say("st-build-status", "");
  showCheck();
  updateButtons();
}

function showSummary() {
  const i = built.info;
  const kv = $("st-summary");
  const rows = [
    ["Tide", `${i.tide.name} (${i.tide.id}, ${i.tide.kind})`],
    ["Current", i.current ? `${i.current.name} (${i.current.id}, bin ${i.current.bin}); floods toward ${i.current.flood_dir}°, ebbs toward ${i.current.ebb_dir}°` : "None"],
    ["Years", `${i.years[0]} to ${i.years[1]}`],
    ["Size", `${i.bytes.toLocaleString()} bytes of 16,128`],
  ];
  if (i.site.offset_min || i.site.height_factor !== 1) rows.push(["Your spot", `${i.site.offset_min} min, heights × ${i.site.height_factor}`]);
  kv.replaceChildren(...rows.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));
  $("st-table").replaceChildren();
  say("st-verdict", "Comparing with NOAA's predictions…");
}

/** "2026-12-19" as "December 19, 2026". */
const longDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** What to expect where the water is nearly level, or the current nearly still, around a turn. */
function roughTimes(c) {
  const off = [c.tide.time_max_min >= 5 && `a high or low up to ${Math.round(c.tide.time_max_min)}`,
    c.current?.slack_max_min >= 5 && `a slack up to ${Math.round(c.current.slack_max_min)}`].filter(Boolean);
  return off.length ? ` The water hardly moves around some turns here, so the clock can show ${off.join(" and ")} minutes from NOAA's time.` : "";
}

function showCheck() {
  const c = built.check;
  const t = $("st-table");
  if (c.error) { t.replaceChildren(); say("st-verdict", c.error, "bad"); return; }
  const tr = (...cells) => el("tr", {}, ...cells.map((x, j) => el(j ? "td" : "th", {}, x)));
  const rows = [
    el("tr", {}, el("th", {}, "Compared"), el("th", {}, "Result"), el("th", {}, "Needs")),
    tr("Highs and lows", `${c.tide.events} matched, ${c.tide.missing} missing, ${c.tide.extra} extra`, "2 or fewer off"),
    tr("Their times", `within ${c.tide.time_max_min} min (typically ${c.tide.time_rms_min})`, "under 5 min, or 30 where the water is within 0.05 ft"),
    tr(c.tide.six_minute ? "Heights every 6 minutes" : "Heights at highs and lows", `typically ${c.tide.height_rms_ft} ft off`, "under 0.1 ft"),
  ];
  if (c.current) {
    if (c.current.six_minute) rows.push(tr("Current every 6 minutes", `typically ${c.current.rms_kn} kn off`, "under 0.1 kn"));
    else {
      rows.push(tr("Strongest flood and ebb: speed", `${c.current.maxima} matched, typically ${c.current.max_speed_rms_kn} kn off`, "under 0.1 kn"));
      rows.push(tr("Strongest flood and ebb: time", `typically ${c.current.max_time_rms_min} min off`, built.info.current.kind === "subordinate" ? "under 10 min" : ""));
    }
    rows.push(tr("Slack water", `${c.current.slacks} matched, within ${c.current.slack_max_min} min`, "under 5 min, or 30 where the current is under 0.1 kn"));
  }
  t.replaceChildren(...rows);
  const months = c.months.filter((m) => !c.skipped.some((s) => s.startsWith(m))).join(", ");
  // said as it was: checked when this site's data was made, or just now
  const when = c.made ? `, as checked on ${c.made.map(longDate).join(" and ")}` : "";
  if (c.passed) say("st-verdict", `Matches NOAA's own predictions (${months})${when}${built.info.site.offset_min || built.info.site.height_factor !== 1 ? ", before your own adjustment" : ""}.${roughTimes(c)}`, "good");
  else say("st-verdict", `Doesn't match NOAA's predictions closely enough${when}${c.skipped.length ? ` (${c.skipped.join("; ")})` : ""}, so it won't be sent to the clock. Pick another station; your other changes can still be saved.`, "bad");
}

$("st-download").addEventListener("click", async () => {
  let file = built?.key === choiceKey() ? built : null;
  if (!file) {                               // the clock's own station: built for the file alone, nothing else changes
    const { offset, factor } = spot(), cur = theCurrent();
    try {
      await noaa.need(choice.tide, cur);
      file = await build(noaa, { tide: choice.tide, current: cur, bin: cur ? choice.bin : null, first: new Date().getUTCFullYear(), last: LAST_YEAR,
        siteOffsetMin: offset, siteFactor: factor });
    } catch (err) { say("st-build-status", err.message, "bad"); return; }
  }
  const i = file.info;
  const name = `${i.tide.id}${i.current ? `-${i.current.id}-${i.current.bin}` : ""}.tpk`;
  const a = el("a", { href: URL.createObjectURL(new Blob([file.blob], { type: "application/octet-stream" })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

// ---- folding the finished sections, and the navigator ------------------------------------

const FOLDS = ["connect", "station"];
const asked = new Set();     // opened by the person: it stays open until they close it

/** Nothing left to do in it, and nothing going on in it. */
function finished(id) {
  if (id === "connect") return phone || (!!clock && !updating && $("fw-update").hidden && $("legacy").hidden);
  if (making || saving) return false;
  return clock ? !!lastInfo && !lastInfo.builtIn && !stationNotSent() : phone && !!built?.check?.passed;
}
const isFolded = (id) => $(`${id}-body`).hidden;

/** Folds or opens a section without moving what's being looked at. */
function setFold(id, on) {
  if (isFolded(id) === on) return;
  const card = $(id), bar = $("cbar").getBoundingClientRect(), top = bar.top < innerHeight / 2 ? bar.bottom : 57;
  // above the window: what's in it holds its place
  const mark = card.getBoundingClientRect().top < top
    ? [...document.querySelectorAll(".app > .card")].find((c) => c !== card && c.getBoundingClientRect().bottom > top) : null;
  const was = mark?.getBoundingClientRect().top;
  document.documentElement.style.overflowAnchor = "none";
  $(`${id}-body`).hidden = on;
  card.classList.toggle("folded", on);
  $(`${id}-fold`).setAttribute("aria-expanded", String(!on));
  $(`${id}-fold`).textContent = on ? "Change" : "Close";
  if (mark) scrollBy({ top: mark.getBoundingClientRect().top - was, behavior: "instant" });
  requestAnimationFrame(() => { document.documentElement.style.overflowAnchor = ""; });
}

/**
 * Folds a finished section, if nobody is in it. now: something just finished it (connecting), so it
 * may fold in sight; otherwise only while it's out of sight, so nothing moves under anyone's hand.
 */
function settleFold(id, now = false) {
  const body = $(`${id}-body`), r = $(id).getBoundingClientRect();
  if (isFolded(id) || asked.has(id) || !finished(id) || body.contains(document.activeElement)) return;
  if (body.querySelector(".msg.bad:not(:empty)")) return;
  if (now || r.bottom < 0 || r.top > innerHeight) setFold(id, true);
}
for (const id of FOLDS) {
  $(`${id}-fold`).addEventListener("click", () => {
    const on = !isFolded(id);
    if (on) asked.delete(id); else asked.add(id);
    setFold(id, on);
    if (id === "station" && !on && choice.tide && !found) lookAround();
  });
}
addEventListener("scrollend", () => { for (const id of FOLDS) settleFold(id); });

/** The parts of Display, and the settings in each. */
const PARTS = { "set-brightness": ["brightness", "night", "night_pct"], "set-screens": ["screens", "rotate", "screen"],
  "set-graph": ["graph", "flow", "sun", "moon", "slack", "mark"], "set-time": ["zone", "clock"], ...GROUPS };

/** What each section says of itself, on its line and in the navigator: in words, with a colour. */
function drawFolds() {
  const short = (id, of) => (of(id)?.name ?? id ?? "").split(",")[0];
  const names = choice.tide ? `${short(choice.tide, tideOf)}${theCurrent() ? ` + ${short(theCurrent(), currentOf)}` : ""}` : "";
  const state = {
    connect: clock ? ["on", `Connected, firmware ${clock.fwVersion}`] : stale ? ["amber", "Update needed"] : updating ? ["amber", "Updating"]
      : phone ? ["", "Connect it from a computer"] : ["", "Not connected"],
    station: stationNotSent() ? ["amber", `${names || "A station file"}, ${phone ? "goes with the link" : clock ? "not saved yet" : "not sent yet"}`]
      : clock && lastInfo ? (lastInfo.builtIn ? ["", "Roche Harbor (default)"] : ["on", names || clockStation]) : ["", "None chosen yet"],
  };
  for (const id of FOLDS) {
    const [cls, text] = state[id];
    for (const at of [`${id}-state`, `nav-${id}`]) {
      $(at).textContent = text;
      $(at).className = `state ${cls}`;
    }
  }
  if (isFolded("connect") && !phone && (!$("fw-update").hidden || !$("legacy").hidden)) setFold("connect", false);
  const word = clock ? "not saved" : "not sent", { keys } = pending();
  let any = unsavedOnClock();
  for (const [id, mine] of Object.entries(PARTS)) {
    const on = keys.some((k) => mine.includes(k));
    any ||= on;
    $(`nav-${id}`).textContent = on ? word : "";
  }
  $("nav-settings").textContent = any ? word : "";
  $("nav-settings").className = `state${any ? " amber" : ""}`;
}

for (const a of document.querySelectorAll("#rail a")) {
  a.addEventListener("click", (e) => {
    e.preventDefault();                       // (the address may hold a link's settings)
    const id = a.getAttribute("href").slice(1), to = $(id);
    if (FOLDS.includes(id) && isFolded(id)) $(`${id}-fold`).click();
    if (to.matches("details")) to.open = true;
    to.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
    const at = to.matches("details") ? to.querySelector("summary") : to.querySelector("h2, h3, legend, select");
    if (!at.matches("summary, select")) at.tabIndex = -1;
    at.focus({ preventScroll: true });
  });
}

// ---- start --------------------------------------------------------------------------

/** The clock bar's height, for what sticks under it. */
function measureBar() {
  const bar = $("cbar");
  const set = () => document.documentElement.style.setProperty("--cbar-h", `${bar.offsetHeight}px`);
  new ResizeObserver(set).observe(bar);
  set();
}

async function start() {
  core = await loadCore();
  core.clock.init();
  sim = new Link(new SimTransport(core));
  await sim.hello();
  await sim.defaults();
  defaults = await sim.get();
  buildForm();
  // the sample station on the preview: Roche Harbor with Spieden Channel's current
  let sample = null;
  try {
    sample = new Uint8Array(await (await fetch(new URL("./sample.tpk", import.meta.url))).arrayBuffer());
    samplePack = packInfo(sample);
    sampleBlob = sample;
    await sim.push(sample, crc32(sample));
    setPreviewName(samplePack);
  } catch {
    setPreviewName(null);
  }
  await sim.set({ lat: SITE.lat.toFixed(3), lon: SITE.lon.toFixed(3) });
  fillForm(await sim.get());
  saved = { ...settingsNow };
  resetTime();
  fitCanvas(canvas);
  requestAnimationFrame(frame);
  $("pv-button").startTick();
  measureBar();

  const verdict = showBrowserBanner($("browser-banner"));
  if (verdict || !SerialTransport.supported()) {
    phone = true;
    document.body.classList.add("no-usb");
    if (verdict) {
      $("usb-none-title").textContent = verdict.title + ".";
      $("usb-none-text").textContent = verdict.computer
        ? "Open this page in Google Chrome or Microsoft Edge (details at the top of the page)."
        : "Use Chrome or Microsoft Edge on a Windows, Mac, Linux or ChromeOS computer.";
    }
    if (verdict && !verdict.computer) {
      // a phone: say it in two lines, the reasons folded away
      const why = el("details", {}, el("summary", {}, "Why"), el("p", {}, verdict.text));
      $("browser-banner").replaceChildren(el("p", { class: "bb-title" }, "Phones can't connect to the clock."),
        el("p", {}, "Choose here, then copy the link for your computer: it carries your settings and stations, but not your exact location. Open it there in Chrome or Edge, connect the clock, and press Save."), why);
    }
    $("usb-none").hidden = false;
    $("usb-yes").hidden = true;
    setFold("connect", true);
    $("cb-copy").hidden = false;
    copyLabel = verdict?.computer ? "Copy link for Chrome or Edge" : "Copy link for my computer";
    $("cb-copy").textContent = copyLabel;
  } else {
    navigator.serial.addEventListener("disconnect", (e) => {
      if (transport && e.target === transport.port) disconnect("The clock was unplugged.");
      if (legacyPort && e.target === legacyPort && !updating) showLegacy(null);
    });
  }
  updateButtons();
  await useLink();

  // the cards: a second copy of the clock's code, with the preview's station and settings
  try {
    cards = await Cards.create();
    if (sample) cards.station(sample, crc32(sample));
    buildCards();
    cardsSynced = "";
    syncCards();
    drawCardNotes();
    // the cards follow the preview's time once a minute
    setInterval(() => { if (!document.hidden && !cards.live) cards.drawAll(previewUtc()); }, 60000);
  } catch (err) {
    for (const p of picCards) p.mini.hidden = true;
    console.warn(`The cards' panels couldn't start: ${err.message}`);
  }
}

start().catch((err) => {
  $("pv-station").textContent = `The preview couldn't start: ${err.message}`;
});

export { parseSettings };
