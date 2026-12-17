// The setup page: a simulated clock for the preview (the clock's own code,
// core.wasm), NOAA for stations, and Web Serial for the real clock. Both
// clocks speak the same USB protocol (link.js), so every change goes to the
// preview first (which checks it exactly as the clock will) and then to the
// clock when one is connected.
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

let core, sim, clock = null, transport = null;
// the firmware this page goes with (filled in by web/sync-site.sh or web/serve.mjs)
const fwMeta = document.querySelector('meta[name="tide-firmware"]');
const siteFw = fwMeta && !fwMeta.content.startsWith("@@") ? { version: fwMeta.content, file: fwMeta.dataset.file } : null;
// a connected clock whose firmware is older than siteFw: shown, but nothing is sent to it
let stale = null;
let updating = false;
const noaa = new Noaa();
let built = null;            // {blob, info, check}
let previewName = "";

// ---- the preview ----------------------------------------------------------------

const canvas = buildPlate($("dev"), "The clock's LED panel");
const view = { speed: 1, simMs: 1000, utc0: 0, lastReal: 0, lastGpsSec: 0, mode: 0 };

function resetTime() {
  view.utc0 = Date.now() / 1000 - view.simMs / 1000;
}

function frame(now) {
  if (!document.hidden) {
    const dt = view.lastReal ? Math.min(250, now - view.lastReal) : 0;
    view.lastReal = now;
    view.simMs += dt * view.speed;
    const utc = Math.floor(view.utc0 + view.simMs / 1000);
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
  const tz = { PT: "America/Los_Angeles", MT: "America/Denver", AZ: "America/Phoenix", CT: "America/Chicago",
    ET: "America/New_York", AKT: "America/Anchorage", HT: "Pacific/Honolulu", UTC: "UTC" }[zone] || "UTC";
  const when = new Date(utc * 1000).toLocaleString("en-US", { timeZone: tz, weekday: "short", month: "short",
    day: "numeric", hour: "numeric", minute: "2-digit" });
  const key = `${when}|${Math.round(ma / 10)}|${mode}`;
  if (key === lastReadout) return;
  lastReadout = key;
  $("pv-time").textContent = `${when} ${zone}`;
  $("pv-power").textContent = `Estimated LED power ≈ ${Math.round(ma)} mA, ${((ma / 1000) * 5).toFixed(1)} W at 5 V`;
  for (const b of $("pv-screens").querySelectorAll("button")) b.setAttribute("aria-pressed", String(+b.dataset.mode === mode));
}

new ResizeObserver(() => fitCanvas(canvas)).observe(canvas);

$("pv-screens").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) core.clock.show(+b.dataset.mode, performance.now());
});
$("pv-speed").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  view.speed = +b.dataset.speed;
  if (view.speed === 1) { view.simMs = Math.max(view.simMs, 1000); resetTime(); }
  for (const x of $("pv-speed").querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
});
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

// After a change, the preview shows the screen it affects, so it's seen at work.
const AFFECTS = {
  graph: ["graph"], past: ["graph"], flow: ["graph"], partial: ["graph"], slack: ["graph", "event"],
  sun: ["graph"], moon: ["graph"], lat: ["graph"], lon: ["graph"], min_ft: ["graph", "level"], max_ft: ["graph", "level"],
  text: ["event"], time: ["clock"], phase: ["clock"], clock: ["clock"], zone: ["clock", "graph"],
  night: ["graph"], night_pct: ["graph"],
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
  if (target && core.clock.mode() !== SCREEN_MODES.indexOf(target)) core.clock.show(SCREEN_MODES.indexOf(target), performance.now());
}

// The preview's screen buttons follow the Screens setting: a screen that's off is
// greyed out, as the clock's button skips it.
const SCREEN_MODES = ["graph", "level", "event", "clock"];
function showScreenButtons(on) {
  for (const b of $("pv-screens").querySelectorAll("button")) {
    const off = !on.has(SCREEN_MODES[+b.dataset.mode]);
    b.disabled = off;
    b.title = off ? "Off in Display settings → Screens" : "";
  }
}

function setPreviewName(inf) {
  previewName = inf ? `${inf.tide.name}${inf.current ? ` · ${inf.current.name}` : " · no current station"}` : "Roche Harbor (built in) · no current station";
  $("pv-station").textContent = `Preview: ${previewName}`;
}

// ---- settings ---------------------------------------------------------------------

let settingsNow = {};        // the preview's settings, as GET gives them
let unsaved = false;

const ZONES = [["PT", "Pacific"], ["MT", "Mountain"], ["AZ", "Arizona"], ["CT", "Central"], ["ET", "Eastern"],
  ["AKT", "Alaska"], ["HT", "Hawaii"], ["UTC", "UTC"]];
// the same names as the clock's FLOW STYLE menu (core/menu.c)
const FLOWS = [["full", "Full: bright pulses up and down the bars"], ["subtle", "Subtle: one faint pulse"],
  ["shade", "Shade: bars brighter as the current strengthens"], ["hues", "Hues: cyan bars on the flood, rose on the ebb"],
  ["bottom", "Bottom: the bottom LEDs brighten on the flood, fade on the ebb"], ["slowbottom", "Slow bottom: the same, slower"],
  ["off", "Off"]];
const GRAPHS = [["day", "Day: midnight to midnight"], ["ahead", "Ahead: the next time each hour comes round"], ["rolling", "Rolling: around now"]];
// the same choices as the clock's NIGHT DIM menu
const NIGHTS = [["off", "Off"], ["21-6", "9 PM to 6 AM"], ["22-6", "10 PM to 6 AM"], ["23-7", "11 PM to 7 AM"]];
// settings and values firmware 1.5 and earlier refuse: sent only to 1.6 and later
const NEW_IN_16 = { night: null, night_pct: null, graph: ["ahead"], flow: ["shade", "hues", "bottom", "slowbottom"] };
const needs16 = (change) => Object.entries(change).some(([k, v]) => k in NEW_IN_16 && (!NEW_IN_16[k] || NEW_IN_16[k].includes(v)));
const SCREENS = [["graph", "Tide graph"], ["level", "Water level"], ["event", "Next tide"], ["clock", "Clock and moon"]];
// the same choices as the clock's own ROTATE SCREENS menu (core/menu.c)
const ROTATES = [["press", "Only on a button press"], ["10", "10 s"], ["15", "15 s"], ["30", "30 s"], ["60", "1 min"], ["300", "5 min"], ["600", "10 min"], ["900", "15 min"]];

const select = (key, options) => el("select", { name: key, id: `cfg-${key}` },
  ...options.map(([v, t]) => el("option", { value: v }, t)));
const check = (key, text) => el("label", { class: "check" }, el("input", { type: "checkbox", name: key, id: `cfg-${key}` }), text);
const field = (text, input, cls = "f") => el("label", { class: cls }, text, input);
const num = (key, min, max, step = 1) => el("input", { type: "number", name: key, id: `cfg-${key}`, min, max, step });
const fieldset = (legend, ...kids) => el("fieldset", {}, el("legend", {}, legend), ...kids);
const row = (...kids) => el("div", { class: "row" }, ...kids);
const hint = (text) => el("p", { class: "hint" }, text);

function buildForm() {
  const f = $("cfg");
  f.append(
    fieldset("Screens",
      row(...SCREENS.map(([v, t]) => el("label", { class: "check" },
        el("input", { type: "checkbox", name: "screens", value: v, id: `cfg-screens-${v}` }), t))),
      row(field("At power on", select("screen", SCREENS)), field("Next screen", select("rotate", ROTATES)))),
    fieldset("Tide graph",
      row(field("Hours across", select("graph", GRAPHS)),
        field("Hours before now", num("past", 0, 23))),
      hint("Day and Ahead line the columns up with the hour marks on the case. Ahead keeps the last 3 hours and shows tomorrow's hours dimmed."),
      row(field("Current", select("flow", FLOWS), "f grow")),
      row(check("partial", "Part-lit bar tops"), check("slack", "Slack water marks")),
      row(check("sun", "Sun on the top row"), check("moon", "Moon on the top row")),
      row(field("Lowest (ft)", num("min_ft", -20, 40)), field("Highest (ft)", num("max_ft", -20, 40))),
      el("p", { class: "hint", id: "cfg-range-note" }, "The water level that fills the graph and the level screen. Choosing a station sets these from its predicted tides.")),
    fieldset("Time and text",
      row(field("Time zone", select("zone", ZONES.map(([v, t]) => [v, `${t} (${v})`]))),
        field("Clock", select("clock", [["12", "12 hour"], ["24", "24 hour"]]))),
      row(check("time", "Time on the clock screen"), check("phase", "Moon phase on the clock screen")),
      row(field("Scrolling text", select("text", [["slow", "Slow"], ["medium", "Medium"], ["fast", "Fast"]])))),
    fieldset("Brightness",
      row(el("label", { class: "f grow" }, el("span", {}, "Brightness ", el("output", { id: "cfg-brightness-out" })),
        el("input", { type: "range", name: "brightness", id: "cfg-brightness", min: 1, max: 100, step: 1 }))),
      hint("At any brightness the firmware keeps the LEDs under its fixed limit of about 1 A."),
      row(field("Night dimming", select("night", NIGHTS)), field("Night brightness (%)", num("night_pct", 8, 100))),
      hint("By the clock's time. At night the clock is never brighter than the night brightness, a button press included.")),
    fieldset("Place and GPS",
      row(field("Latitude", num("lat", -90, 90, 0.001)), field("Longitude", num("lon", -180, 180, 0.001)),
        el("button", { type: "button", class: "tool", id: "cfg-from-station" }, "Use the tide station's")),
      hint("For sunrise, sunset and the moon on the top row."),
      row(field("Stale after (minutes)", num("stale", 1, 10000)))),
  );
  f.addEventListener("change", onFormChange);
  f.addEventListener("input", (e) => {
    if (e.target.name === "brightness") $("cfg-brightness-out").textContent = `${e.target.value} %`;
  });
  $("cfg-from-station").addEventListener("click", () => {
    const pos = stationPosition();
    if (!pos) { say("cfg-status", "Choose a tide station first (Find stations, above).", "bad"); return; }
    applyChange({ lat: pos.lat.toFixed(3), lon: pos.lon.toFixed(3) });
  });
}

const ONOFF = ["partial", "slack", "sun", "moon", "time", "phase"];

function fillForm(s) {
  settingsNow = s;
  const f = $("cfg");
  const on = new Set((s.screens || "").split(","));
  for (const [v] of SCREENS) $(`cfg-screens-${v}`).checked = on.has(v);
  for (const k of ONOFF) if ($(`cfg-${k}`)) $(`cfg-${k}`).checked = s[k] === "on";
  for (const k of ["screen", "graph", "flow", "zone", "clock", "text", "past", "min_ft", "max_ft", "lat", "lon", "stale", "brightness", "night_pct"]) {
    const input = f.elements[k];
    if (input && s[k] !== undefined) input.value = s[k];
  }
  const rot = $("cfg-rotate");
  if (![...rot.options].some((o) => o.value === s.rotate)) rot.append(el("option", { value: s.rotate }, `${s.rotate} s`));
  rot.value = s.rotate;
  const night = $("cfg-night");
  if (s.night && ![...night.options].some((o) => o.value === s.night)) night.append(el("option", { value: s.night }, s.night.replace("-", ":00 to ") + ":00"));
  if (s.night) night.value = s.night;
  // only a rolling graph has hours before now; midnight to midnight is fixed
  $("cfg-past").closest("label").hidden = s.graph !== "rolling";
  showScreenButtons(on);
  $("cfg-brightness-out").textContent = `${s.brightness} %`;
  if (!clock) $("cfg-brightness").max = 100;
}

function formValue(name) {
  const f = $("cfg");
  if (name === "screens") return SCREENS.map(([v]) => v).filter((v) => $(`cfg-screens-${v}`).checked).join(",");
  if (ONOFF.includes(name)) return f.elements[name].checked ? "on" : "off";
  return String(f.elements[name].value).trim();
}

async function onFormChange(e) {
  const name = e.target.name;
  if (!name) return;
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

/** Preview first (the clock's own checks), then the connected clock. */
async function applyChange(change) {
  try {
    await sim.set(change);
  } catch (err) {
    say("cfg-status", `${Object.keys(change).join(" and ")}: ${err.message}`, "bad");
    fillForm(await sim.get());
    return;
  }
  const before = settingsNow;
  fillForm(await sim.get());
  if (change.screen !== undefined) core.clock.show(SCREEN_MODES.indexOf(change.screen), performance.now());
  else showChange(change, before);
  if (!clock) { say("cfg-status", "Shown on the preview. Connect the clock to send it there."); return; }
  if (needs16(change) && olderVersion(clock.fwVersion, "1.6")) {
    say("cfg-status", `Shown on the preview. This clock runs firmware ${clock.fwVersion ?? "1.1 or earlier"}: update it to 1.6 or later for this setting.`, "bad");
    return;
  }
  try {
    await clock.set(change);
    unsaved = true;
    say("cfg-status", "Changed on the clock. Save to keep it after the clock restarts.");
  } catch (err) {
    say("cfg-status", `The clock refused it: ${err.message}`, "bad");
  }
  refreshUsb();
}

$("cfg-save").addEventListener("click", async () => {
  try {
    await clock.save();
    unsaved = false;
    say("cfg-status", "Saved on the clock.", "good");
  } catch (err) { say("cfg-status", `Couldn't save: ${err.message}`, "bad"); }
  refreshUsb();
});

$("cfg-read").addEventListener("click", () => readClockSettings());

$("cfg-defaults").addEventListener("click", async () => {
  await sim.defaults();
  const d = await sim.get();
  fillForm(d);
  if (clock) {
    try {
      await clock.defaults();
      unsaved = true;
      say("cfg-status", "Back to the defaults on the clock. Save to keep them.");
    } catch (err) { say("cfg-status", `The clock refused it: ${err.message}`, "bad"); }
    refreshUsb();
  } else say("cfg-status", "Back to the defaults on the preview.");
});

/** The clock's settings, onto the preview and the form. */
async function readClockSettings() {
  try {
    const s = await clock.get();
    const { lat, lon, ...rest } = s;
    // the clock's values first (it may allow more than this page's build), then the place
    await sim.set(rest).catch(async () => {
      for (const [k, v] of Object.entries(rest)) await sim.set({ [k]: v }).catch(() => {});
    });
    await sim.set({ lat, lon }).catch(() => {});
    fillForm(await sim.get());
    $("cfg-brightness").max = 100;
    say("cfg-status", "Read the clock's settings.", "good");
  } catch (err) { say("cfg-status", `Couldn't read the settings: ${err.message}`, "bad"); }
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
  unsaved = false;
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
  say("usb-status", "Connected.", "good");
  await refreshUsb();
  await readClockSettings();
  updateButtons();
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
  updateButtons();
}

async function refreshUsb() {
  const l = clock || stale;
  if (!l) return;
  try {
    const i = await l.info();
    $("usb-info").hidden = false;
    $("usb-station").textContent = i.station === "built-in" ? "Built in (Roche Harbor)" : `${i.station}, ${i.years} (${i.source})`;
    $("usb-current").textContent = i.current === "-" ? "None" : i.current;
    const label = { saved: "Saved", default: "Defaults (never saved)", unsaved: "Changed, not saved" }[i.settings] || i.settings;
    $("usb-settings").textContent = label;
    $("usb-settings").className = i.settings === "unsaved" ? "unsaved" : "";
    unsaved = i.settings === "unsaved";
  } catch (err) {
    await disconnect(`Lost the clock: ${err.message}`);
  }
  updateButtons();
}

function updateButtons() {
  const on = !!clock;
  $("usb-connect").hidden = !!transport;
  $("usb-any").hidden = !!transport;
  $("usb-disconnect").hidden = !transport;
  $("usb-connect").disabled = $("usb-any").disabled = updating;
  $("usb-boot").disabled = !transport || updating;
  $("fw-again").disabled = !on || !siteFw || updating;
  $("fw-go").disabled = updating;
  $("legacy-boot").disabled = updating || !$("legacy-ack").checked;
  $("cfg-save").disabled = !on || !unsaved;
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

$("st-here").addEventListener("click", () => {
  if (!navigator.geolocation) { say("st-status", "This browser can't share your location; type it in.", "bad"); return; }
  say("st-status", "Asking for your location…");
  navigator.geolocation.getCurrentPosition((p) => {
    $("st-lat").value = p.coords.latitude.toFixed(3);
    $("st-lon").value = p.coords.longitude.toFixed(3);
    say("st-status", "");
    find();
  }, () => say("st-status", "No location: type the latitude and longitude instead.", "bad"), { timeout: 15000 });
});

$("st-find").addEventListener("click", () => find());

async function find(keep = false) {
  if (!keep) mapZoom = 1;
  const lat = parseFloat($("st-lat").value), lon = parseFloat($("st-lon").value);
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) { say("st-status", "Latitude is -90 to 90 and longitude -180 to 180.", "bad"); return; }
  if (!found) say("st-status", "Downloading NOAA's station lists (about 5 MB, once)…");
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
$("pk-cur-none").addEventListener("click", () => { choice.current = null; choice.bin = null; drawPicked(); drawMap(); });

function chooseTide(s) { choice.tide = s.id; $("st-build").disabled = false; drawPicked(); drawMap(); }
function chooseCurrent(c) {
  if (c.unsupported) return;
  choice.current = c.id;
  choice.bin = c.bins[0].bin;
  drawPicked();
  drawMap();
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
    withRows.place = { change: null, text: "Location: NOAA's station list couldn't be reached, so the tide station's position isn't known. Set it under Display settings → Place and GPS." };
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
  await sim.push(blob, crc32(blob));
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
  try {
    if (built.info.current?.kind === "subordinate" && (clock.packVersion ?? 2) < 3) {
      throw new Error("this current station needs the clock's firmware 1.2 or later. Update the clock's firmware (below), then send it again");
    }
    await clock.push(built.blob, crc32(built.blob), (p) => { bar.value = p; });
  } catch (err) {
    say("st-push-status", `Not sent: ${err.message}. The clock kept its old station.`, "bad");
    bar.hidden = true;
    await refreshUsb();
    return;
  }
  // then the ticked rows that go with it, in one step (after connecting, the preview took the clock's settings)
  const change = withChange();
  try {
    if (Object.keys(change).length) {
      await sim.set(change).catch(() => {});
      fillForm(await sim.get());
      await clock.set(change);
      const what = WITH.filter((k) => withRows[k]?.on).map((k) => ({ range: "height range", place: "location", zone: "time zone" }[k]));
      say("st-push-status", `The clock has the new station and is using it now, with its ${what.join(", ").replace(/, ([^,]*)$/, " and $1")}. `
        + "Save on the clock (under Display settings) to keep those settings after it restarts.", "good");
      say("cfg-status", "Changed on the clock with the station. Save to keep it after the clock restarts.");
    } else {
      say("st-push-status", "The clock has the new station and is using it now.", "good");
    }
  } catch (err) {
    say("st-push-status", `The clock has the new station, but refused the settings that go with it: ${err.message}.`, "bad");
  } finally {
    bar.hidden = true;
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

async function start() {
  core = await loadCore();
  core.clock.init();
  sim = new Link(new SimTransport(core));
  buildForm();
  // the sample station on the preview: Roche Harbor with Spieden Channel's current
  try {
    const sample = new Uint8Array(await (await fetch(new URL("./sample.tpk", import.meta.url))).arrayBuffer());
    await sim.push(sample, crc32(sample));
    setPreviewName(packInfo(sample));
  } catch {
    setPreviewName(null);
  }
  await sim.set({ lat: SITE.lat.toFixed(3), lon: SITE.lon.toFixed(3) });
  fillForm(await sim.get());
  resetTime();
  fitCanvas(canvas);
  requestAnimationFrame(frame);
  $("pv-button").startTick();

  const verdict = showBrowserBanner($("browser-banner"));
  if (verdict || !SerialTransport.supported()) {
    if (verdict) {
      $("usb-none-title").textContent = verdict.title + ".";
      $("usb-none-text").textContent = verdict.computer
        ? "Open this page in Google Chrome or Microsoft Edge (details at the top of the page)."
        : "Use Chrome or Microsoft Edge on a Windows, Mac, Linux or ChromeOS computer.";
    }
    $("usb-none").hidden = false;
    $("usb-yes").hidden = true;
  } else {
    navigator.serial.addEventListener("disconnect", (e) => {
      if (transport && e.target === transport.port) disconnect("The clock was unplugged.");
      if (legacyPort && e.target === legacyPort && !updating) showLegacy(null);
    });
  }
  updateButtons();
}

start().catch((err) => {
  $("pv-station").textContent = `The preview couldn't start: ${err.message}`;
});

export { parseSettings };
