// The setup page: a simulated clock for the preview (the clock's own code,
// core.wasm), NOAA for stations, and Web Serial for the real clock. Both
// clocks speak the same USB protocol (link.js), so every change goes to the
// preview first (which checks it exactly as the clock will) and then to the
// clock when one is connected. The clock bar on top counts what the clock
// has that it hasn't saved, and undoes or saves it.
import { loadCore } from "./core.js";
import { Link, SerialTransport, SimTransport, SEEED_VID, olderVersion, parseSettings } from "./link.js";
import { FlashError, SamBA, SerialIO, flash, parseUf2 } from "./samba.js";
import { showBrowserBanner } from "./browser.js";
import { Noaa } from "./noaa.js";
import { build, crc32, info as packInfo, search, SITE } from "./pack.js";
import { validate } from "./validate.js";
import { buildPlate, drawPanel, fitCanvas } from "./panel.js";
import { landPath } from "./land.js";
import { offerZone } from "./zone.js";
import { Cards } from "./cards.js";
import { packForInfo } from "./follow.js";
import { SCREEN_TOKENS, ZONE_TZ, atLocalMinute, changes, clockText, decodeLink, encodeLink, localMinute, needsVersion,
  parseInfo, revertChange, takes } from "./setup-model.js";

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
const say = (id, text, kind = "") => {
  const s = $(id);
  s.textContent = text;
  s.className = `msg${kind ? ` ${kind}` : ""}`;
};
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

let core, sim, clock = null, transport = null, cards = null;
// the firmware this page goes with (filled in by web/sync-site.sh or web/serve.mjs)
const fwMeta = document.querySelector('meta[name="tide-firmware"]');
const siteFw = fwMeta && !fwMeta.content.startsWith("@@") ? { version: fwMeta.content, file: fwMeta.dataset.file } : null;
// a connected clock whose firmware is older than siteFw: shown, but nothing is sent to it
let stale = null;
let updating = false;
const noaa = new Noaa();
let built = null;            // {blob, info, check}
let previewName = "";
let previewPack = null;      // {blob, info, key, assumed, note} on the preview now; null: the sample
let samplePack = null;       // the preview's own station until another: Roche Harbor with Spieden Channel

// ---- the preview ----------------------------------------------------------------

const canvas = buildPlate($("dev"), "The clock's LED panel");
// the preview's time: real time ("now"), or a minute of today chosen on the slider, running on from there
const view = { simMs: 1000, utc0: 0, lastReal: 0, lastGpsSec: 0, now: true };

const zoneTz = () => ZONE_TZ[settingsNow.zone] || "America/Los_Angeles";
const previewUtc = () => Math.floor(view.utc0 + view.simMs / 1000);

function resetTime() {
  view.utc0 = Date.now() / 1000 - view.simMs / 1000;
}

/** The preview at a minute of today (the clock's zone), or back to now. */
function setDay(minute) {
  if (minute == null) {
    view.now = true;
    resetTime();
  } else {
    view.now = false;
    const t = atLocalMinute(Date.now() / 1000, zoneTz(), minute);
    view.utc0 = t - view.simMs / 1000;
  }
  $("pv-now").setAttribute("aria-pressed", String(view.now));
  lastReadout = "";
  cards?.drawAll(previewUtc());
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
  const day = new Date(utc * 1000).toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" });
  const key = `${day}|${minute}|${Math.round(ma / 10)}|${mode}|${settingsNow.clock}`;
  if (key === lastReadout) return;
  lastReadout = key;
  const when = `${day} · ${clockText(minute, settingsNow.clock === "24")} ${zone}`;
  $("pv-time").textContent = when;
  const slider = $("pv-day");
  if (document.activeElement !== slider || view.now) slider.value = String(Math.min(1435, Math.floor(minute / 5) * 5));
  slider.setAttribute("aria-valuetext", when);
  $("pv-power").textContent = `Estimated LED power ≈ ${Math.round(ma)} mA, ${((ma / 1000) * 5).toFixed(1)} W at 5 V`;
  for (const b of $("pv-screens").querySelectorAll("button")) b.setAttribute("aria-pressed", String(+b.dataset.mode === mode));
}

new ResizeObserver(() => fitCanvas(canvas)).observe(canvas);

/**
 * The preview to a screen. Its time is the last frame's: the clock counts how long a screen has
 * been up from it, and a time after the next frame's (performance.now() can be) reads as a
 * screen up for 49 days, so the rotation would move straight on.
 */
const showScreen = (mode) => core.clock.show(mode, view.lastReal || performance.now());

$("pv-screens").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b && !b.disabled) showScreen(+b.dataset.mode);
});
$("pv-day").addEventListener("input", (e) => setDay(+e.target.value));
$("pv-now").addEventListener("click", () => setDay(null));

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
  text: ["event"], time: ["clock"], phase: ["clock"], clock: ["clock"], zone: ["clock", "graph"],
  night: ["graph"], night_pct: ["graph"], mark: ["graph"],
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
  const target = want.find((v) => on.has(v) && previewHas(v));
  if (target && core.clock.mode() !== SCREEN_MODES.indexOf(target)) showScreen(SCREEN_MODES.indexOf(target));
}

const previewHas = (screen) => screen !== "current" || previewCaps.current;

// The preview's screen buttons follow the Screens setting: a screen that's off is
// greyed out, as the clock's button skips it.
function showScreenButtons(on) {
  for (const b of $("pv-screens").querySelectorAll("button")) {
    const name = SCREEN_MODES[+b.dataset.mode];
    if (!previewHas(name)) {
      b.disabled = true;
      b.title = "Firmware 1.7 draws this screen; the preview's copy of the clock's code is older";
      continue;
    }
    const off = !on.has(name);
    b.disabled = off;
    b.title = off ? "Off in Display → Screens" : "";
  }
}

function setPreviewName(inf, note = "") {
  previewName = inf ? `${inf.tide.name}${inf.current ? ` · ${inf.current.name}` : " · no current station"}` : "Roche Harbor (built in) · no current station";
  $("pv-station").textContent = `Preview: ${previewName}`;
  $("pv-note").textContent = note;
  $("pv-note").hidden = !note;
  drawCardNotes();
}

/** Puts a station file on the preview (and the cards), or the clock's built-in station for null. */
async function previewStation(blob) {
  if (blob) await sim.push(blob, crc32(blob));
  else await sim.clear();
  cards?.station(blob, blob ? crc32(blob) : 0);
  cards?.drawAll(previewUtc());
}

// ---- settings ---------------------------------------------------------------------

let settingsNow = {};        // the preview's settings, as GET gives them (with extra's)
let extra = {};              // settings the preview's copy of the core doesn't take (newer firmware): kept here
let defaults = {};           // a new clock's settings
const previewCaps = { v17: false, current: false };

const ZONES = [["PT", "Pacific"], ["MT", "Mountain"], ["AZ", "Arizona"], ["CT", "Central"], ["ET", "Eastern"],
  ["AKT", "Alaska"], ["HT", "Hawaii"], ["UTC", "UTC"]];
// the same names as the clock's FLOW STYLE menu (core/menu.c), with what each looks like
const FLOWS = [
  ["full", "Full", "Bright pulses up the bars on the flood, down on the ebb"],
  ["subtle", "Subtle", "One faint pulse"],
  ["shade", "Shade", "Bars brighter as the current strengthens"],
  ["hues", "Hues", "Cyan bars on the flood, rose on the ebb"],
  ["bottom", "Bottom", "Bars still; the bottom LEDs brighten on the flood, fade on the ebb"],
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
const block = (title, aside, ...kids) => el("div", { class: "set" },
  el("div", { class: "set-h" }, el("h3", {}, title), aside ? el("span", { class: "aside", id: aside.id }, aside.text || "") : ""), ...kids);

/** A picture card: a checkbox or radio, a title, and the clock's own panel. */
function pic(type, key, value, title, sub) {
  const mini = el("div", { class: "mini" }, el("p", { class: "ph", hidden: true }));
  const input = el("input", { type, name: key, value, id: `cfg-${key}-${value}` });
  const card = el("label", { class: "pic", id: `cfg-${key}-${value}-card` },
    el("span", { class: "pic-h" }, input, el("span", {}, title, sub ? el("small", {}, sub) : "")),
    el("span", { class: "badge", hidden: true }), mini);
  return { card, mini, input };
}

const picCards = [];         // {card, mini, input, key, value, entry}

function buildForm() {
  const f = $("cfg");
  const screenPics = SCREENS.map(([v, t]) => ({ ...pic("checkbox", "screens", v, t), key: "screens", value: v }));
  const flowPics = FLOWS.map(([v, t, sub]) => ({ ...pic("radio", "flow", v, t, sub), key: "flow", value: v }));
  picCards.push(...screenPics, ...flowPics);
  const markInput = el("input", { type: "number", name: "mark_ft", id: "cfg-mark_ft", min: -5, max: 20, step: 0.1, inputmode: "decimal" });
  f.append(
    block("Brightness", { id: "cfg-brightness-out" },
      el("label", { class: "visually-hidden", for: "cfg-brightness" }, "Brightness"),
      el("input", { type: "range", name: "brightness", id: "cfg-brightness", min: 1, max: 100, step: 1 }),
      hint("At any brightness the firmware keeps the LEDs under its fixed limit of about 1 A.")),
    el("div", { class: "set" },
      el("div", { class: "set-h" }, el("h3", { id: "cfg-night-h" }, "Night dimming"), toggle("night_on", "cfg-night-on", "Night dimming")),
      el("div", { class: "grid3", id: "cfg-night-times" },
        field("From", select("night_from", HOURS)), field("Until", select("night_to", HOURS)),
        field("Dim to", select("night_pct", NIGHT_PCTS.map((p) => [p, `${p} %`])))),
      hint("By the clock's time. At night the clock is never brighter than this, a button press included.")),
    block("Screens", { id: "cfg-screens-count" },
      el("div", { class: "pics", role: "group", "aria-labelledby": "cfg-screens-h" }, ...screenPics.map((p) => p.card)),
      hint("Current now shows the current's speed and direction at the current station: a prediction for that spot, not for navigation or diving. It needs a current station and firmware 1.7.", { id: "cfg-current-note" })),
    el("div", { class: "set" }, el("div", { class: "grid2" },
      field("Change screen every", select("rotate", ROTATES)),
      segment("graph", "Graph shows", [["day", "Today"], ["ahead", "Next 24 hours"]])),
    hint("Today runs midnight to midnight under the hour marks. Next 24 hours keeps each column under its mark but shows the next time that hour comes round: the last 3 hours stay, and tomorrow's hours are dimmed.")),
    block("Current style", { id: "cfg-flow-aside", text: "how moving water shows" },
      el("div", { class: "pics", role: "radiogroup", "aria-label": "Current style" }, ...flowPics.map((p) => p.card)),
      hint("", { id: "cfg-flow-note" })),
    el("div", { class: "set" }, el("div", { class: "grid2" },
      field("Time zone", select("zone", ZONES.map(([v, t]) => [v, `${t} (${v})`]))),
      segment("clock", "Clock", [["12", "12 hour"], ["24", "24 hour"]]))),
    el("details", { class: "more", id: "cfg-more" }, el("summary", {}, "More settings"),
      fieldset("Screens",
        row(field("At power on", select("screen", SCREENS))),
        hint("The screen the clock starts on. Shown only when screens change on a button press: otherwise the rotation moves on within the minute.", { id: "cfg-screen-note" }),
        row(check("time", "Time on the clock screen"), check("phase", "Moon phase on the clock screen")),
        row(field("Scrolling text", select("text", [["slow", "Slow"], ["medium", "Medium"], ["fast", "Fast"]])))),
      fieldset("Tide graph",
        row(check("sun", "Sun on the top row"), check("moon", "Moon on the top row")),
        row(check("partial", "Part-lit bar tops"), check("slack", "Slack water marks")),
        row(el("label", { class: "check" }, el("input", { type: "radio", name: "graph", value: "rolling", id: "cfg-graph-rolling" }),
          "Rolling graph, around now"), field("Hours before now", num("past", 0, 23))),
        hint("A rolling graph's columns don't line up with the hour marks on the case."),
        row(field("Lowest (ft)", num("min_ft", -20, 40)), field("Highest (ft)", num("max_ft", -20, 40))),
        el("p", { class: "hint", id: "cfg-range-note" }, "The water level that fills the graph and the level screen. Choosing a station sets these from its predicted tides.")),
      fieldset("Tide mark",
        row(toggle("mark_on", "cfg-mark-on", "Tide mark"), field("Below (ft)", markInput)),
        hint("A dim line across the hours when the water is below this height: for a beach, a dock or a boat ramp. It is accurate to one row of the graph (1¾ ft on the usual scale), so take it as a mark, never as a promise that the water is deep or shallow enough. Needs firmware 1.7.", { id: "cfg-mark-note" })),
      fieldset("Place and GPS",
        row(field("Latitude", num("lat", -90, 90, 0.001)), field("Longitude", num("lon", -180, 180, 0.001)),
          el("button", { type: "button", class: "tool", id: "cfg-from-station" }, "Use the tide station's")),
        hint("For sunrise, sunset and the moon on the top row. It stays out of the link for another computer."),
        row(field("Stale after (minutes)", num("stale", 1, 10000))))),
  );
  $("cfg-screens-count").parentElement.querySelector("h3").id = "cfg-screens-h";
  f.addEventListener("change", onFormChange);
  f.addEventListener("input", (e) => {
    if (e.target.name === "brightness") $("cfg-brightness-out").textContent = `${e.target.value} %`;
  });
  $("cfg-from-station").addEventListener("click", () => {
    const pos = stationPosition();
    if (!pos) { say("cfg-status", "Choose a tide station first (Choose the stations, above).", "bad"); return; }
    applyChange({ lat: pos.lat.toFixed(3), lon: pos.lon.toFixed(3) });
  });
}

/** The cards' panels, once the cards' clock is running. */
function buildCards() {
  for (const p of picCards) {
    const what = p.key === "flow" ? { flow: p.value } : { mode: SCREEN_MODES.indexOf(p.value) };
    p.entry = cards.add(p.mini, p.card, what, `${p.card.querySelector(".pic-h > span").firstChild.textContent}, on the clock`);
    if (p.value === "current" && !cards.hasCurrentScreen) {
      p.entry.unsupported = true;
      const ph = p.mini.querySelector(".ph");
      ph.textContent = "Drawn by firmware 1.7";
      ph.hidden = false;
      p.mini.append(ph);
    }
  }
}

/** The notes on the cards: what the preview's station or the clock can't show. */
function drawCardNotes() {
  const hasCurrent = previewPack ? !!previewPack.info?.current : !!samplePack?.current;
  const cur = picCards.find((p) => p.value === "current");
  if (cur) {
    const badge = cur.card.querySelector(".badge");
    const old = clock && olderVersion(clock.fwVersion, "1.7");
    badge.textContent = old ? `This clock: firmware ${clock.fwVersion}` : !hasCurrent ? "No current station" : "";
    badge.hidden = !badge.textContent;
  }
  if ($("cfg-flow-note")) {
    $("cfg-flow-note").textContent = hasCurrent ? "Without a current station the bars stay blue, whatever the style."
      : "The preview's station has no current station, so these look alike: choose a current station to see them.";
  }
}

// settings that are on or off
const ONOFF = ["partial", "slack", "sun", "moon", "time", "phase"];

function fillForm(s) {
  settingsNow = { ...s, ...extra };
  s = settingsNow;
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
  $("cfg-graph-rolling").checked = s.graph === "rolling";
  const rot = $("cfg-rotate");
  if (s.rotate !== undefined && ![...rot.options].some((o) => o.value === s.rotate)) rot.append(el("option", { value: s.rotate }, `${s.rotate} s`));
  rot.value = s.rotate;
  // night: off, or from-to hours
  const night = /^(\d+)-(\d+)$/.exec(s.night || "");
  $("cfg-night-on").checked = !!night;
  $("cfg-night_from").value = night ? night[1] : "22";       // off: the menu's 10P-6A, ready to switch on
  $("cfg-night_to").value = night ? night[2] : "6";
  const pct = $("cfg-night_pct");
  if (s.night_pct !== undefined && ![...pct.options].some((o) => o.value === s.night_pct)) pct.append(el("option", { value: s.night_pct }, `${s.night_pct} %`));
  if (s.night_pct !== undefined) pct.value = s.night_pct;
  for (const k of ["night_from", "night_to"]) $(`cfg-${k}`).disabled = !night;
  // the tide mark: off, or a height
  const mark = s.mark && s.mark !== "off" ? s.mark : null;
  $("cfg-mark-on").checked = !!mark;
  if (mark) $("cfg-mark_ft").value = mark;
  $("cfg-mark_ft").disabled = !mark;
  // only a rolling graph has hours before now; the start screen matters only without rotation
  $("cfg-past").closest("label").hidden = s.graph !== "rolling";
  $("cfg-screen").closest("label").hidden = s.rotate !== "press" && s.rotate !== "0";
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

/**
 * The part of a change the preview's copy of the core takes: without 1.7 it has no tide
 * mark and no current-now screen. What it can't take is kept in `extra`.
 */
function forPreview(change) {
  const out = { ...change };
  if (!previewCaps.v17) {
    if ("mark" in out) { extra.mark = out.mark; delete out.mark; }
    if (out.screen === "current") { extra.screen = out.screen; delete out.screen; } else if ("screen" in out) delete extra.screen;
    if ("screens" in out) {
      const list = out.screens.split(",");
      if (list.includes("current")) {
        extra.screens = out.screens;
        const rest = list.filter((v) => v !== "current").join(",");
        if (rest) out.screens = rest; else delete out.screens;
      } else delete extra.screens;
    }
  }
  return out;
}

/** The preview's settings now, with what only the page keeps. */
async function previewSettings() { return { ...(await sim.get()), ...extra }; }

/** Settings onto the preview only, one at a time if it refuses them together. */
async function toPreview(values) {
  const { lat, lon, ...rest } = forPreview(values);
  await sim.set(rest).catch(async () => {
    for (const [k, v] of Object.entries(rest)) await sim.set({ [k]: v }).catch(() => { extra[k] = v; });
  });
  if (lat !== undefined) await sim.set({ lat, lon }).catch(() => {});
  fillForm(await previewSettings());
}

/** Preview first (the clock's own checks), then the connected clock. */
async function applyChange(change) {
  const extraBefore = { ...extra };
  try {
    await sim.set(forPreview(change));
  } catch (err) {
    extra = extraBefore;
    say("cfg-status", `${Object.keys(change).join(" and ")}: ${err.message}`, "bad");
    fillForm(await previewSettings());
    return false;
  }
  const before = settingsNow;
  fillForm(await previewSettings());
  if (change.screen !== undefined) showScreen(SCREEN_MODES.indexOf(change.screen));
  else showChange(change, before);
  const unseen = !previewCaps.v17 && ("mark" in change || /current/.test(`${change.screens}${change.screen}`))
    ? " The preview's copy of the clock's code is older than firmware 1.7, so it can't show this yet." : "";
  if (!clock) {
    say("cfg-status", `Shown on the preview.${unseen} ${phone ? "Copy the link for your computer to send it there." : "Connect the clock to send it there."}`);
    updateBar();
    return true;
  }
  if (!takes(clock.fwVersion, change)) {
    say("cfg-status", `Shown on the preview. This clock runs firmware ${clock.fwVersion ?? "1.1 or earlier"}: update it to ${needsVersion(change)} or later for this setting.`, "bad");
    updateBar();
    return false;
  }
  try {
    await clock.set(change);
    Object.assign(onClock, change);
    say("cfg-status", `Changed on the clock.${unseen} Save to keep it after the clock restarts.`);
  } catch (err) {
    say("cfg-status", `The clock refused it: ${err.message}`, "bad");
  }
  updateBar();
  refreshUsb();
  return true;
}

$("cfg-read").addEventListener("click", () => readClockSettings());

$("cfg-defaults").addEventListener("click", async () => {
  await sim.defaults();
  extra = {};
  if (!previewCaps.v17) extra.mark = "off";
  fillForm(await previewSettings());
  if (clock) {
    try {
      await clock.defaults();
      onClock = await clock.get();
      say("cfg-status", "Back to the defaults on the clock. Save to keep them.");
    } catch (err) { say("cfg-status", `The clock refused it: ${err.message}`, "bad"); }
    refreshUsb();
  } else say("cfg-status", "Back to the defaults on the preview.");
  updateBar();
});

/** The clock's settings, onto the preview and the form; they're what Undo goes back to. */
async function readClockSettings() {
  try {
    const s = await clock.get();
    saved = { ...s };
    onClock = { ...s };
    extra = {};
    if (!previewCaps.v17) extra.mark = s.mark ?? "off";
    await toPreview(s);
    say("cfg-status", "Read the clock's settings.", "good");
  } catch (err) { say("cfg-status", `Couldn't read the settings: ${err.message}`, "bad"); }
  updateBar();
}

// ---- the clock bar: what the clock has that isn't saved, Undo and Save --------------------

let saved = {};              // what Undo goes back to: the clock's saved settings, or the page's starting ones
let onClock = {};            // the connected clock's settings now (saved plus what the page sent)
let phone = false;           // this browser can't reach the clock (no Web Serial): it copies a link instead
let fromLink = null;         // settings from a link made on a phone, still to go to the clock
let lastCount = 0;

/** Changes not saved: on the clock when one is connected, else on the preview against where it started. */
function pending() {
  return clock ? changes(saved, onClock) : changes(saved, settingsNow);
}

function updateBar() {
  const { count } = pending();
  const box = $("cb-changes");
  const text = count === 0 ? (clock ? "Saved" : "No changes")
    : `${count} change${count === 1 ? "" : "s"} ${clock ? "not saved" : savedFromDefaults ? "from the defaults" : "on the preview"}`;
  $("cb-count").textContent = text;
  box.classList.toggle("none", count === 0);
  $("cfg-save").disabled = !clock || (count === 0 && !clockUnsaved);
  $("cb-undo").disabled = count === 0 || updating;
  // spoken once when changes appear, and once when they're gone, not on every change
  if ((count > 0) !== (lastCount > 0)) $("cb-say").textContent = count > 0 ? `${text}.` : clock ? "No changes left to save." : "";
  lastCount = count;
  // the state of the clock
  const dot = $("cb-dot");
  dot.className = `dot${clock ? " on" : stale ? " amber" : ""}`;
  $("cb-text").textContent = clock ? `Clock connected · firmware ${clock.fwVersion} · ${clockStation}`
    : stale ? `Clock connected · firmware ${stale.fwVersion ?? "1.1 or earlier"} · update needed`
    : phone ? "This browser can't connect to the clock" : "No clock connected";
  $("cb-connect").hidden = phone || !!transport || updating;
}
let savedFromDefaults = true;
let clockUnsaved = false;     // INFO says settings=unsaved
let clockStation = "";

$("cfg-save").addEventListener("click", async () => {
  try {
    await clock.save();
    saved = { ...onClock };
    clockUnsaved = false;
    say("cfg-status", "Saved on the clock.", "good");
  } catch (err) { say("cfg-status", `Couldn't save: ${err.message}`, "bad"); }
  updateBar();
  refreshUsb();
});

$("cb-undo").addEventListener("click", () => undo());

/**
 * Back to the saved settings. Firmware 1.7 does it itself (REVERT, which answers as GET);
 * older firmware gets the settings the page last read or saved, in one SET. With no clock,
 * the preview goes back to where it started.
 */
async function undo() {
  if (clock) {
    try {
      if (!olderVersion(clock.fwVersion, "1.7")) {
        const s = await clock.revert();
        saved = { ...s };
        onClock = { ...s };
      } else {
        const back = revertChange(saved, onClock);
        await clock.set(back);
        Object.assign(onClock, back);
      }
      extra = {};
      if (!previewCaps.v17) extra.mark = onClock.mark ?? "off";
      await toPreview(onClock);
      say("cfg-status", "Back to the settings saved on the clock.", "good");
    } catch (err) {
      say("cfg-status", `Couldn't undo: ${err.message}`, "bad");
    }
    refreshUsb();
  } else {
    const back = revertChange(saved, settingsNow);
    await toPreview(back);
    say("cfg-status", "Back to where the preview started.");
  }
  updateBar();
}

// a clock with changes not saved: say so before the page goes
addEventListener("beforeunload", (e) => {
  if (clock && pending().count > 0) { e.preventDefault(); e.returnValue = ""; }
});

$("cb-connect").addEventListener("click", () => connect([{ usbVendorId: SEEED_VID }]));

/** The link for a computer: the display settings in its # part, which never reaches a server. No location. */
function linkForComputer() {
  return `${location.origin}${location.pathname}${encodeLink(settingsNow, defaults)}`;
}

$("cb-copy").addEventListener("click", async () => {
  const url = linkForComputer();
  $("cb-link").value = url;
  $("cb-copy-out").hidden = false;
  try {
    await navigator.clipboard.writeText(url);
    say("cfg-status", "Copied. Open the link on a computer, in Chrome or Edge, connect the clock there and save.", "good");
  } catch {
    say("cfg-status", "Copy the link below and open it on a computer, in Chrome or Edge.");
    $("cb-link").select();
  }
});

/** Settings from a link (made on a phone): onto the preview now, and onto the clock once it's connected. */
async function useLink() {
  fromLink = decodeLink(location.hash);
  if (!fromLink) return;
  await toPreview(fromLink);
  say("cfg-status", `These ${Object.keys(fromLink).length} settings came from a link and are on the preview. Connect the clock to send them, then save.`);
  updateBar();
}

/** After connecting: the link's settings go to the clock as changes, to save or undo. */
async function sendLink() {
  if (!fromLink || !clock) return;
  const change = Object.fromEntries(Object.entries(fromLink).filter(([k, v]) => takes(clock.fwVersion, { [k]: v })));
  const left = Object.keys(fromLink).filter((k) => !(k in change));
  fromLink = null;
  history.replaceState(null, "", location.pathname + location.search);
  if (!Object.keys(change).length) return;
  if (await applyChange(change)) {
    say("cfg-status", `The settings from the link are on the clock${left.length ? ` (not ${left.join(", ")}: they need newer firmware)` : ""}. Save to keep them.`);
  }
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
  if (siteFw && olderVersion(link.fwVersion, siteFw.version)) {
    stale = link;
    document.body.classList.add("fw-stale");
    showUpdate("Update the clock's firmware",
      `This clock runs firmware ${link.fwVersion ?? "1.1 or earlier"}, and this page goes with ${siteFw.version}. `
      + "Update it first: until then the page sends nothing to the clock, and the station and settings parts below are greyed out.");
    say("usb-status", `Connected, but the clock's firmware is out of date.`, "bad");
    await refreshUsb();
    updateButtons();
    return;
  }
  clock = link;
  savedFromDefaults = false;
  say("usb-status", "Connected.", "good");
  await readClockSettings();
  await refreshUsb();
  await sendLink();
  drawCardNotes();
  updateButtons();
  poll();
}

function showUpdate(title, why) {
  $("fw-update-title").textContent = title;
  $("fw-update-why").textContent = why;
  $("fw-go").textContent = siteFw ? `Install firmware ${siteFw.version}` : "Install the firmware";
  say("fw-status", "");
  $("fw-update").hidden = false;
}

function hideUpdate() {
  stale = null;
  document.body.classList.remove("fw-stale");
  if (!updating) $("fw-update").hidden = true;
}

async function disconnect(note = "Disconnected.") {
  const t = transport;
  clock = null;
  transport = null;
  hideUpdate();
  if (t) await t.close();
  $("usb-info").hidden = true;
  say("usb-status", note);
  clockUnsaved = false;
  drawCardNotes();
  updateButtons();
}

let lastInfo = null;
let busy = 0;                // sending a station or settings: no polling meanwhile

/** INFO: the station (which the preview follows) and whether the settings are saved. */
async function refreshUsb() {
  const l = clock || stale;
  if (!l) return;
  try {
    busy++;
    const i = parseInfo(await l.cmd("INFO"));
    $("usb-info").hidden = false;
    $("usb-station").textContent = i.builtIn ? "Built in (Roche Harbor)"
      : `${i.station}${i.years ? `, ${i.years.join(" to ")}` : ""}${i.source ? ` (${i.source})` : ""}`;
    $("usb-current").textContent = i.current ? `${i.current}${i.bin != null ? `, bin ${i.bin}` : ""}` : "None";
    const label = { saved: "Saved", default: "Defaults (never saved)", unsaved: "Changed, not saved" }[i.settings] || i.settings;
    $("usb-settings").textContent = label;
    $("usb-settings").className = i.settings === "unsaved" ? "unsaved" : "";
    const was = lastInfo;
    lastInfo = i;
    clockUnsaved = i.settings === "unsaved";
    // saved on the clock's own menu: that saves what the page sent too
    if (clock && was?.settings === "unsaved" && i.settings !== "unsaved" && pending().count > 0) {
      saved = { ...onClock };
      say("cfg-status", "The clock saved its settings (from its own menu), these changes with them.", "good");
    }
    if (clock) followClock(i);
  } catch (err) {
    await disconnect(`Lost the clock: ${err.message}`);
  } finally {
    busy--;
  }
  updateButtons();
}

// while the page is in view, INFO every few seconds: the clock's own menu may save or change things
let pollTimer = 0;
function poll() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    if (!clock) return;
    if (!document.hidden && !busy && !updating) await refreshUsb();
    poll();
  }, 4000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && clock) refreshUsb(); });

/**
 * The preview follows the connected clock's station: the same file, rebuilt from NOAA (or the
 * browser's copy of it), or the built-in station. Offline, or a station NOAA doesn't know: the
 * preview keeps its station and says so.
 */
let following = "";
async function followClock(i) {
  const want = JSON.stringify([i.station, i.current, i.bin, i.offset, i.factor]);
  if (want === following) return;
  following = want;
  if (i.builtIn) {
    clockStation = "built-in station (Roche Harbor)";
    previewPack = { info: null, key: "built-in" };
    await previewStation(null);
    setPreviewName(null, "The clock's own station: built into its firmware.");
    updateBar();
    return;
  }
  clockStation = `${i.station}${i.current ? ` + ${i.current}` : ""}`;
  updateBar();
  // the station file this page just built and sent: no need to ask NOAA
  if (built && built.info.tide.id === i.station && (built.info.current?.id ?? null) === i.current
    && (i.bin == null || built.info.current?.bin === i.bin)) {
    clockStation = `${built.info.tide.name}${built.info.current ? ` + ${built.info.current.name}` : ""}`;
    previewPack = { blob: built.blob, info: built.info };
    await previewStation(built.blob);
    setPreviewName(built.info);
    updateBar();
    return;
  }
  $("pv-station").textContent = `Preview: getting the clock's station (${clockStation}) from NOAA…`;
  try {
    const out = await packForInfo(noaa, i, { storage: localStorage });
    if (following !== want) return;
    const inf = packInfo(out.blob);
    previewPack = { ...out, info: inf };
    await previewStation(out.blob);
    clockStation = `${inf.tide.name}${inf.current ? ` + ${inf.current.name}` : ""}`;
    const guessed = out.assumed.map((a) => (a === "depth" ? `the current at NOAA's first depth (bin ${inf.current?.bin})` : "no adjustment for your exact spot"));
    setPreviewName(inf, guessed.length ? `This clock's firmware doesn't say everything about its station file, so the preview assumes ${guessed.join(" and ")}.` : "");
  } catch (err) {
    if (following !== want) return;
    setPreviewName(previewPack ? previewPack.info : samplePack, `The clock's station (${clockStation}) couldn't be fetched from NOAA (${err.message.replace(/\.$/, "")}), so the preview shows ${previewPack?.info ? "the station it had" : "the sample station"}.`);
  }
  updateBar();
}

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
  $("st-clear").disabled = !on;
  $("st-push").disabled = !on || !built || !built.check?.passed;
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
      transport = null;
      clock = null;
      stale = null;
      document.body.classList.remove("fw-stale");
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

let found = null;            // search() result
const choice = { tide: null, current: null, bin: null };

function stationPosition() {
  const t = found?.tide.find((s) => s.id === choice.tide);
  return t ? { lat: t.lat, lon: t.lon } : null;
}

// Station files always run from this year through 2099, the last year NOAA predicts
// (so the last year the file can be checked against).
const LAST_YEAR = 2099;

// where the list measures from: a station found by name, your location, or a typed position
let place = { kind: "place" };

$("st-here").addEventListener("click", () => {
  if (!navigator.geolocation) { say("st-status", "This browser can't share your location; search by name or type it in.", "bad"); return; }
  say("st-status", "Asking for your location…");
  navigator.geolocation.getCurrentPosition((p) => {
    $("st-lat").value = p.coords.latitude.toFixed(3);
    $("st-lon").value = p.coords.longitude.toFixed(3);
    say("st-status", "");
    place = { kind: "you" };
    find();
  }, () => say("st-status", "No location: search by name, or type the latitude and longitude instead.", "bad"), { timeout: 15000 });
});

$("st-find").addEventListener("click", () => { place = { kind: "place" }; find(); });

// ---- by name: NOAA's station names (no towns), then what is near the match ----

let listsLoaded = false;

async function lists() {
  if (!listsLoaded) say("st-status", "Downloading NOAA's station lists (about 6 MB, once)…");
  const out = await Promise.all([noaa.tideListing(), noaa.currentListing()]);
  listsLoaded = true;
  return out;
}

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
    ...tides.filter(hit).map((s) => ({ id: s.id, name: s.name, state: s.state || "", lat: +s.lat, lon: +s.lng, tide: true })),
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
  $("st-list-from").textContent = "";
  $("st-rows").replaceChildren(...shown.map((m) => stationRow(m, m.tide, `${m.state ? `${m.state} · ` : ""}NOAA ${m.id}`,
    el("button", { type: "button", class: "tool", "aria-label": `Show ${m.name} and the stations near it`, onclick: () => goToMatch(m) }, "Show"))));
  $("st-list").hidden = false;
}

function goToMatch(m) {
  place = { kind: "match", match: m };
  $("st-lat").value = m.lat.toFixed(3);
  $("st-lon").value = m.lon.toFixed(3);
  find();
}

function stationRow(s, isTide, sub, button, chosen = false) {
  return el("div", { class: `srow${chosen ? " chosen" : ""}` },
    el("span", { class: `mk${isTide ? "" : " c"}${s.unsupported ? " off" : ""}`, "aria-hidden": "true" }),
    el("span", {}, el("b", {}, s.name), el("small", {}, sub)),
    el("span", { class: "kind" }, isTide ? "Tide" : "Current"),
    button);
}

/** The match, and the tide and current stations nearest it, with a Use button each. */
async function drawNear() {
  if (!found) return;
  let states = new Map();
  try { states = new Map((await noaa.tideListing()).map((s) => [s.id, s.state || ""])); } catch { /* no states */ }
  const m = place.kind === "match" ? place.match : null;
  const from = m ? m.name.split(",")[0] : place.kind === "you" ? "your location" : "the place";
  $("st-list-h").textContent = m ? "1 match, and what is near it" : "The nearest stations";
  $("st-list-from").textContent = `distance from ${from}`;
  const tides = found.tide.slice(0, 4), curs = found.current.slice(0, 4);
  const rows = [];
  const use = (s, isTide) => {
    const chosen = isTide ? choice.tide === s.id : choice.current === s.id;
    return el("button", { type: "button", class: "tool", disabled: chosen || !!s.unsupported,
      "aria-label": chosen ? `${s.name}: chosen` : `Use ${s.name} as the ${isTide ? "tide" : "current"} station`,
      onclick: () => (isTide ? chooseTide(s) : chooseCurrent(s)) }, chosen ? "Chosen" : "Use");
  };
  const sub = (s, isTide) => {
    const st = isTide ? states.get(s.id) : "";
    const isMatch = m && s.id === m.id;
    return `${st ? `${st} · ` : ""}NOAA ${s.id} · ${isMatch ? "the match" : `${s.miles} mi`}${s.unsupported ? " · can't be predicted" : ""}`;
  };
  const all = [...tides.map((s) => [s, true]), ...curs.map((s) => [s, false])];
  // the match first, then by distance
  all.sort((a, b) => (m && b[0].id === m.id) - (m && a[0].id === m.id) || a[0].miles - b[0].miles);
  for (const [s, isTide] of all) rows.push(stationRow(s, isTide, sub(s, isTide), use(s, isTide), isTide ? choice.tide === s.id : choice.current === s.id));
  $("st-rows").replaceChildren(...rows);
  $("st-list").hidden = false;
}

async function find(keep = false) {
  if (!keep) mapZoom = 1;
  const lat = parseFloat($("st-lat").value), lon = parseFloat($("st-lon").value);
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) { say("st-status", "Latitude is -90 to 90 and longitude -180 to 180.", "bad"); return; }
  if (!found && !listsLoaded) say("st-status", "Downloading NOAA's station lists (about 6 MB, once)…");
  $("st-find").disabled = true;
  try {
    found = await search(noaa, lat, lon, 12);
  } catch (err) {
    say("st-status", err.message, "bad");
    return;
  } finally {
    $("st-find").disabled = false;
  }
  if (found.tide[0]?.miles > 60) say("st-status", `The nearest tide station is ${found.tide[0].miles} miles away. NOAA's stations cover the US coasts and islands.`, "bad");
  else say("st-status", "");
  // after a drag, keep the stations chosen if they're still on the map
  if (!(keep && found.tide.some((s) => s.id === choice.tide))) choice.tide = found.tide[0]?.id ?? null;
  if (!(keep && (choice.current === null || found.current.some((c) => c.id === choice.current)))) {
    const cur = found.current.find((c) => !c.unsupported && c.miles < 30);
    choice.current = cur?.id ?? null;
    choice.bin = cur?.bins[0]?.bin ?? null;
  }
  $("st-finder").hidden = false;
  drawPicked();
  drawMap();
  drawNear();
  $("st-build").disabled = !choice.tide;
}

const depthText = (b) => (b.depth_ft == null ? `bin ${b.bin}` : `${b.depth_ft} ft deep (bin ${b.bin})`);

/** The chosen stations, beside the map. */
function drawPicked() {
  const t = found.tide.find((s) => s.id === choice.tide);
  $("pk-tide").textContent = t ? t.name : "None";
  $("pk-tide-sub").textContent = t ? `${t.id} · ${t.miles} mi · ${t.kind === "harmonic" ? "harmonic" : `predicted from ${t.referenceName || t.reference}`}` : "";
  const c = found.current.find((s) => s.id === choice.current);
  $("pk-cur").textContent = c ? c.name : "None: the graph shows the tide only";
  $("pk-cur-sub").textContent = c ? `${c.id} · ${c.miles} mi${c.kind === "subordinate" ? ` · predicted from ${c.referenceName || "a reference station"}` : ""}` : "";
  $("pk-cur-none").hidden = !c;
  const sel = $("pk-bin");
  $("pk-bin-f").hidden = !c;
  if (c) {
    sel.replaceChildren(...c.bins.map((b) => el("option", { value: b.bin, selected: b.bin === choice.bin }, depthText(b))));
    sel.disabled = c.bins.length < 2;
  }
}

$("pk-bin").addEventListener("change", (e) => { choice.bin = +e.target.value; drawPicked(); });
$("pk-cur-none").addEventListener("click", () => { choice.current = null; choice.bin = null; drawPicked(); drawMap(); drawNear(); });

function chooseTide(s) { choice.tide = s.id; $("st-build").disabled = false; drawPicked(); drawMap(); drawNear(); }
function chooseCurrent(c) {
  if (c.unsupported) return;
  choice.current = c.id;
  choice.bin = c.bins[0].bin;
  drawPicked();
  drawMap();
  drawNear();
}

// ---- the map's tooltip -------------------------------------------------------

function tipLines(s, isTide) {
  const lines = [[s.name, "tt"], [`${isTide ? "Tide" : "Current"} station ${s.id} · ${s.miles} mi from the place`, ""]];
  if (isTide) {
    lines.push([s.kind === "harmonic"
      ? "Harmonic: predicted from NOAA's own constants for this spot."
      : `Subordinate: predicted from ${s.referenceName || s.reference} (${s.reference}) with NOAA's time and height corrections.`, ""]);
    lines.push([s.id === choice.tide ? "Chosen." : "Click to choose it.", "act"]);
  } else {
    if (s.kind === "harmonic") lines.push([`Depths: ${s.bins.map(depthText).join(", ")}.`, ""]);
    else if (s.kind === "subordinate") lines.push([`Subordinate: predicted from ${s.referenceName ?? "another current station"}, with NOAA's time and speed corrections.`, ""]);
    else lines.push(["NOAA lists no constants or reference station for it, so it can't be predicted.", "off"]);
    if (!s.unsupported) lines.push([s.id === choice.current ? "Chosen." : "Click to choose it.", "act"]);
  }
  return lines;
}

function showTip(marker, s, isTide) {
  const tip = $("st-tip");
  const fill = () => tip.replaceChildren(...tipLines(s, isTide).map(([t, cls]) => el("span", { class: cls }, t)));
  fill();
  // a subordinate current's reference: one small request, the first time
  if (!isTide && s.kind === "subordinate" && s.referenceName === undefined) {
    s.referenceName = null;
    noaa.currentOffsets(s.id, s.bins[0].bin).then(async (o) => {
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
  const pts = [...found.tide, ...found.current];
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
  const g = node("g", { id: "st-map-g" });
  const step = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500].find((s) => reach / s <= 4) || 1000;
  for (let r = step; r <= reach * 1.05; r += step) {
    g.append(node("circle", { class: "ring", r: r * scale }));
    g.append(node("text", { class: "ringlabel", x: 3, y: -r * scale - 3 }, `${r} mi`));
  }
  g.append(node("path", { class: "site", d: "M-7 0H7M0 -7V7" }));
  const marker = (n, s, isTide, choose) => {
    n.setAttribute("tabindex", "0");
    n.setAttribute("role", "button");
    n.setAttribute("aria-label", `${isTide ? "Tide" : "Current"}: ${s.name}, ${s.miles} miles${s.unsupported ? ", can't be used" : ""}`);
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
    marker(node("circle", { class: `t${sel ? " sel" : ""}`, cx: x, cy: y, r: sel ? 7 : 5 }), s, true, chooseTide);
  }
  for (const s of found.current) {
    const [x, y] = xy(s);
    const sel = s.id === choice.current, r = sel ? 8 : 6;
    marker(node("path", { class: `c${sel ? " sel" : ""}${s.unsupported ? " off" : ""}`,
      d: `M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z` }), s, false, chooseCurrent);
  }
  svg.replaceChildren(g);
  hideTip();

  // the land under it all, when its files arrive (OpenStreetMap, from this site)
  const project = (la, lo) => xy({ lat: la, lon: lo });
  landPath({ lat, lon, miles: reach, project }).then((d) => {
    if (token !== mapDraw || !d) return;
    g.prepend(node("path", { class: "land", d }));
  }).catch(() => { /* no land: the stations still show */ });
}

// zoom: the buttons and the wheel; the land's detail follows how far the map reaches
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
  let wheel = 0;
  $("st-map").addEventListener("wheel", (e) => {
    if (!found) return;
    e.preventDefault();
    wheel += e.deltaY;
    if (Math.abs(wheel) < 60) return;
    zoomMap(wheel < 0 ? 1.5 : 1 / 1.5);
    wheel = 0;
  }, { passive: false });
}

// drag the map to look somewhere else: the stations are found again around its new middle
let dragFrom = null, dragMoved = false;
{
  const svg = $("st-map");
  const units = () => (2 * MAP_R) / svg.getBoundingClientRect().width;     // map units per screen pixel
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
  const end = (e) => {
    if (!dragFrom || e.pointerId !== dragFrom.id) return;
    const moved = dragMoved;
    const dx = (e.clientX - dragFrom.x) * units(), dy = (e.clientY - dragFrom.y) * units();
    dragFrom = null;
    svg.classList.remove("dragging");
    setTimeout(() => { dragMoved = false; }, 0);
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
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);
}

$("st-build").addEventListener("click", async () => {
  const first = Math.min(new Date().getUTCFullYear(), LAST_YEAR), last = LAST_YEAR;
  $("st-build").disabled = true;
  $("st-progress").hidden = false;
  $("st-result").hidden = true;
  try {
    const out = await build(noaa, {
      tide: choice.tide, current: choice.current, bin: choice.bin, first, last,
      siteOffsetMin: Math.round(+$("st-offset").value || 0), siteFactor: +$("st-factor").value || 1,
      progress: (m) => say("st-status", `${m}…`),
    });
    await useFile(out.blob);
  } catch (err) {
    say("st-status", err.message, "bad");
  } finally {
    $("st-build").disabled = false;
    $("st-progress").hidden = true;
  }
});

$("st-file").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  if (f.size > 16384) { say("st-status", "That file is too big to be a station file.", "bad"); return; }
  try {
    $("st-progress").hidden = false;
    await useFile(new Uint8Array(await f.arrayBuffer()));
  } catch (err) {
    say("st-status", err.message, "bad");
  } finally {
    $("st-progress").hidden = true;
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
const RANGE_NOTE = "The water level that fills the graph and the level screen. Choosing a station sets these from its predicted tides.";

/** The tide station's place and standard time from NOAA's list, or null if NOAA can't be reached. */
async function stationMeta(id) {
  try {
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
  fillForm(await previewSettings());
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

/** The ticked rows' settings, in one change. */
function withChange() {
  return Object.assign({}, ...WITH.map((k) => withRows[k]).filter((r) => r?.on && r.change).map((r) => r.change));
}

/**
 * Offers what goes with a station file: the graph's height range from its predicted tides, the
 * tide station's position (for the sun and moon), and this computer's time zone.
 */
async function offerWith(blob, inf) {
  for (const k of WITH) if (withRows[k]?.on) await setWith(k, false);
  withRows = {};
  const r = predictedRange(blob, inf);
  if (r) {
    let min = Math.floor(r.lo), max = Math.ceil(r.hi);
    if (max - min < 2) max = min + 2;                  // the clock's own minimum spread
    min = Math.max(-20, min); max = Math.min(40, max);
    withRows.range = { change: { min_ft: String(min), max_ft: String(max) },
      text: `Graph height range: ${min} to ${max} ft, from its predicted tides (${r.lo.toFixed(1)} to ${r.hi.toFixed(1)} ft over the next 19 years)`,
      note: `Set for ${inf.tide.name}: its predicted tides over the next 19 years run from ${r.lo.toFixed(1)} ft to ${r.hi.toFixed(1)} ft (MLLW), rounded out to ${min} and ${max} ft. You can change them.` };
  } else {
    withRows.range = { change: null, text: "Graph height range: couldn't be worked out from this file" };
  }
  const meta = await stationMeta(inf.tide.id);
  if (meta) {
    const lat = meta.lat.toFixed(3), lon = meta.lon.toFixed(3);
    withRows.place = { change: { lat, lon }, text: `Location: ${lat}, ${lon}, the tide station's, for sunrise, sunset and the moon` };
  } else {
    withRows.place = { change: null, text: "Location: NOAA's station list couldn't be reached, so the tide station's position isn't known. Set it under Display → More settings → Place and GPS." };
  }
  const offer = offerZone(Intl.DateTimeFormat().resolvedOptions().timeZone, meta ? { name: inf.tide.name, std: meta.std } : null);
  withRows.zone = offer.zone
    ? { change: { zone: offer.zone.id }, text: `Time zone: ${offer.zone.name} (${offer.zone.id}), this computer's`, tick: offer.tick }
    : { change: null, text: "Time zone: none to offer" };
  for (const k of WITH) {
    const row = withRows[k];
    $(`st-with-${k}`).disabled = !row.change;
    $(`st-with-${k}`).checked = false;
    row.on = false;
    $(`st-with-${k}-t`).textContent = row.text;
  }
  $("st-with-note").textContent = offer.note;
  $("st-with-note").hidden = !offer.note;
  for (const k of WITH) if (withRows[k].change && withRows[k].tick !== false) await setWith(k, true);
}

for (const k of WITH) $(`st-with-${k}`).addEventListener("change", (e) => setWith(k, e.target.checked));

/** Shows a station file, puts it on the preview, and checks it against NOAA. */
async function useFile(blob) {
  const inf = packInfo(blob);
  if (!inf.crc_ok) throw new Error("This station file is damaged (its checksum doesn't match).");
  built = { blob, info: inf, check: null };
  previewPack = { blob, info: inf };
  await previewStation(blob);
  await offerWith(blob, inf);
  setPreviewName(inf);
  showSummary();
  $("st-result").hidden = false;
  say("st-push-status", "");
  updateButtons();
  try {
    built.check = await validate(noaa, core, blob, { progress: (m) => say("st-status", `${m}…`) });
    say("st-status", "");
  } catch (err) {
    built.check = { passed: false, error: err.message };
    say("st-status", err.message, "bad");
  }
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
  say("st-verdict", "Checking against NOAA's predictions…");
}

function showCheck() {
  const c = built.check;
  const t = $("st-table");
  if (c.error) { t.replaceChildren(); say("st-verdict", c.error, "bad"); return; }
  const tr = (...cells) => el("tr", {}, ...cells.map((x, j) => el(j ? "td" : "th", {}, x)));
  const rows = [
    el("tr", {}, el("th", {}, "Compared"), el("th", {}, "Result"), el("th", {}, "Needs")),
    tr("Highs and lows", `${c.tide.events} matched, ${c.tide.missing} missing, ${c.tide.extra} extra`, "2 or fewer off"),
    tr("Their times", `within ${c.tide.time_max_min} min (typically ${c.tide.time_rms_min})`, "under 5 min"),
    tr(c.tide.six_minute ? "Heights every 6 minutes" : "Heights at highs and lows", `typically ${c.tide.height_rms_ft} ft off`, "under 0.1 ft"),
  ];
  if (c.current) {
    if (c.current.six_minute) rows.push(tr("Current every 6 minutes", `typically ${c.current.rms_kn} kn off`, "under 0.1 kn"));
    else {
      rows.push(tr("Strongest flood and ebb: speed", `${c.current.maxima} matched, typically ${c.current.max_speed_rms_kn} kn off`, "under 0.1 kn"));
      rows.push(tr("Strongest flood and ebb: time", `typically ${c.current.max_time_rms_min} min off`, "under 10 min"));
    }
    rows.push(tr("Slack water", `${c.current.slacks} matched, within ${c.current.slack_max_min} min`, "under 5 min"));
  }
  t.replaceChildren(...rows);
  const months = c.months.filter((m) => !c.skipped.some((s) => s.startsWith(m))).join(", ");
  if (c.passed) say("st-verdict", `Matches NOAA's own predictions (${months}).`, "good");
  else say("st-verdict", `Doesn't match NOAA's predictions closely enough${c.skipped.length ? ` (${c.skipped.join("; ")})` : ""}, so it won't be sent to the clock.`, "bad");
}

$("st-download").addEventListener("click", () => {
  const i = built.info;
  const name = `${i.tide.id}${i.current ? `-${i.current.id}-${i.current.bin}` : ""}.tpk`;
  const a = el("a", { href: URL.createObjectURL(new Blob([built.blob], { type: "application/octet-stream" })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

$("st-push").addEventListener("click", async () => {
  const bar = $("st-push-progress");
  bar.hidden = false;
  bar.value = 0;
  $("st-push").disabled = true;
  say("st-push-status", "Sending…");
  busy++;
  try {
    if (built.info.current?.kind === "subordinate" && (clock.packVersion ?? 2) < 3) {
      throw new Error("this current station needs the clock's firmware 1.2 or later. Update the clock's firmware (below), then send it again");
    }
    await clock.push(built.blob, crc32(built.blob), (p) => { bar.value = p; });
  } catch (err) {
    say("st-push-status", `Not sent: ${err.message}. The clock kept its old station.`, "bad");
    bar.hidden = true;
    busy--;
    await refreshUsb();
    return;
  }
  // then the ticked rows that go with it, in one step (after connecting, the preview took the clock's settings)
  const change = withChange();
  try {
    if (Object.keys(change).length) {
      await sim.set(change).catch(() => {});
      fillForm(await previewSettings());
      await clock.set(change);
      Object.assign(onClock, change);
      const what = WITH.filter((k) => withRows[k]?.on).map((k) => ({ range: "height range", place: "location", zone: "time zone" }[k]));
      say("st-push-status", `The clock has the new station and is using it now, with its ${what.join(", ").replace(/, ([^,]*)$/, " and $1")}. `
        + "Save on the clock (in the bar at the top) to keep those settings after it restarts.", "good");
      say("cfg-status", "Changed on the clock with the station. Save to keep it after the clock restarts.");
    } else {
      say("st-push-status", "The clock has the new station and is using it now.", "good");
    }
  } catch (err) {
    say("st-push-status", `The clock has the new station, but refused the settings that go with it: ${err.message}.`, "bad");
  } finally {
    bar.hidden = true;
    busy--;
    updateBar();
    await refreshUsb();
  }
});

$("st-clear").addEventListener("click", async () => {
  if (!confirm("Forget the clock's station file and go back to the built-in station?")) return;
  try {
    await clock.clear();
    say("st-push-status", "The clock is back on its built-in station.", "good");
  } catch (err) { say("st-push-status", err.message, "bad"); }
  await refreshUsb();
});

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
  // what this copy of the clock's code takes: the tide mark and the current-now screen are firmware 1.7's
  previewCaps.v17 = await sim.set({ mark: "off" }).then(() => true, () => false);
  previewCaps.current = await sim.set({ screens: "graph,level,event,current,clock" }).then(() => true, () => false);
  await sim.defaults();
  defaults = await sim.get();
  if (!previewCaps.v17) { extra.mark = "off"; defaults.mark = "off"; }
  buildForm();
  // the sample station on the preview: Roche Harbor with Spieden Channel's current
  let sample = null;
  try {
    sample = new Uint8Array(await (await fetch(new URL("./sample.tpk", import.meta.url))).arrayBuffer());
    samplePack = packInfo(sample);
    await sim.push(sample, crc32(sample));
    setPreviewName(samplePack);
  } catch {
    setPreviewName(null);
  }
  await sim.set({ lat: SITE.lat.toFixed(3), lon: SITE.lon.toFixed(3) });
  fillForm(await previewSettings());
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
        el("p", {}, "Choose here, then copy the link for your computer: it carries these display settings (never your location). Open it there in Chrome or Edge, connect the clock and save."), why);
    }
    $("usb-none").hidden = false;
    $("usb-yes").hidden = true;
    $("cfg-save").hidden = true;
    $("cb-copy").hidden = false;
    $("cb-copy").textContent = verdict?.computer ? "Copy link for Chrome or Edge" : "Copy link for my computer";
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
