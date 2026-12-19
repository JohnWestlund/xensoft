// The user guide: the clock's own firmware (core.wasm) drawing each screen,
// with a colour key, the sky row's brackets, and a carousel of the other
// screens at different points in the tide. All of it runs the sample station
// (Roche Harbor, with Spieden Channel's current) in the clock's default time
// zone (Pacific).
import { loadCore } from "./core.js";
import { Link, SimTransport } from "./link.js";
import { crc32, SITE } from "./pack.js";
import { buildPlate, drawPanel, fitCanvas } from "./panel.js";

const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const ZONE = "America/Los_Angeles";
const MODE = { graph: 0, level: 1, event: 2, clock: 3, current: 4 };
const COL = { HIGH: 1, LOW: 2, SLACK: 4, SUNRISE: 8, SUNSET: 16, MOONRISE: 32, MOONSET: 64, SUN_UP: 128, MOON_UP: 256 };

const hm = (t) => new Date(t * 1000).toLocaleTimeString("en-US", { timeZone: ZONE, hour: "numeric", minute: "2-digit" });
const day = (t) => new Date(t * 1000).toLocaleDateString("en-US", { timeZone: ZONE, weekday: "long", month: "long", day: "numeric" });
const hourName = (h) => `${(h + 11) % 12 + 1} ${h < 12 ? "AM" : "PM"}`;
const ft = (v) => `${v < 0 ? "−" : "+"}${Math.abs(v).toFixed(1)} ft`;
const kn = (v) => Math.abs(v) < 0.2 ? "slack" : `${v > 0 ? "flood" : "ebb"} ${Math.abs(v).toFixed(1)} kn`;

let sample;
/** A simulated clock with the sample station and every screen on, changed only by the page. */
async function newClock() {
  const core = await loadCore();
  core.clock.init();
  const sim = new Link(new SimTransport(core));
  if (!sample) {
    const res = await fetch(new URL("./sample.tpk", import.meta.url));
    if (!res.ok) throw new Error(`sample.tpk: HTTP ${res.status}`);
    sample = new Uint8Array(await res.arrayBuffer());
  }
  await sim.push(sample, crc32(sample));
  await sim.set({ lat: SITE.lat.toFixed(3), lon: SITE.lon.toFixed(3), screens: "graph,level,event,current,clock", rotate: "press" });
  // the same station on its own, for the numbers in the text
  core.pack.load(sample);
  return core;
}

/** Runs a clock on a canvas: time from utc() each second, one frame per animation frame. */
function run(core, canvas, utc, after) {
  let lastSec = 0;
  const t0 = performance.now();
  function frame(now) {
    if (!document.hidden && canvas.isConnected) {
      const ms = 1000 + (now - t0);
      const u = utc && Math.floor(utc(now));
      if (u && u !== lastSec) { core.clock.gps(u, ms); lastSec = u; }
      const rgb = core.clock.render(ms, now);
      drawPanel(canvas, rgb, core.clock.brightness());
      if (after) after(rgb);
    }
    if (reduceMotion) setTimeout(() => requestAnimationFrame(frame), 1000);
    else requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function plate(fig, label) {
  const canvas = buildPlate(fig, label);
  new ResizeObserver(() => fitCanvas(canvas)).observe(canvas);
  fitCanvas(canvas);
  return canvas;
}

/* ---- the tide graph: key, hover, sky brackets ------------------------------------ */

// what each LED on the graph is, from the column's flags, the row and the colour shown
const KINDS = {
  bar: { name: "Tide bar", c: "0,30,110", text: "The hour's predicted height, from −4 ft at the bottom to +10 ft at the top (1¾ ft a row). The top LED is part-lit for the part of a row, which gives the in-between blues." },
  now: { name: "Now", c: "200,200,200", text: "The bar for the hour you're in, pulsing grey-white. A darker pulse runs through it at the speed of the current right now: up on the flood, down on the ebb, still at slack." },
  high: { name: "High tide", c: "0,220,90", text: "On top of the bar in the hour of a high water." },
  low: { name: "Low tide", c: "220,90,0", text: "On top of the bar in the hour of a low water." },
  slack: { name: "Slack water", c: "150,50,230", text: "The bottom LED in each hour with a slack, when the current turns. Needs a current station." },
  pulse: { name: "Current pulse", c: "90,170,230", text: "A pale pulse with a short tail running up the bar on the flood and down it on the ebb, faster for a stronger current. Needs a current station." },
  sunEdge: { name: "Sunrise, sunset", c: "255,110,0", text: "Top row, bright orange in the hour the sun rises or sets." },
  sunUp: { name: "Sun up", c: "60,38,0", text: "Top row, dim gold in the hours of daylight. The sun wins over the moon." },
  moonEdge: { name: "Moonrise, moonset", c: "140,140,165", text: "Top row, silver in the hour the moon rises or sets." },
  moonUp: { name: "Moon up", c: "12,12,17|60,60,85", text: "Top row, a cool glow while the moon is up and the sun is down: faint near new moon, brighter toward full." },
  dark: { name: "Dark sky", c: "", text: "Top row, off: the sun and the moon are both down." },
  stale: { name: "No GPS lately", c: "160,70,0", text: "An amber dot pulsing in the top right corner, on any screen. The clock sets its time from GPS and keeps running without it; the dot comes when it hasn't heard from GPS for a while (30 minutes, unless the setup page sets another). The tides and time still show, and the dot goes away when GPS comes back. If you see it often, move the clock nearer a window." },
};
// the colours of the tide and current screens
const SCREEN_KINDS = {
  highTide: { name: "High tide next", c: "0,220,140", text: "Next tide: green chevrons pointing up, the time, then the height. They move faster the faster the water rises." },
  lowTide: { name: "Low tide next", c: "40,100,255", text: "Next tide: blue chevrons pointing down, the time, then the height. They move faster the faster the water falls." },
  flood: { name: "Flood", c: "0,170,230", text: "Current now: cyan chevrons pointing up, and the speed in knots. They move faster for a stronger current." },
  ebb: { name: "Ebb", c: "230,50,110", text: "Current now: rose chevrons pointing down, and the speed in knots." },
  slackNow: { name: "Slack", c: "150,60,240", text: "Current now: violet for the next slack water's time, and for = SLACK while the water stands still (under 0.2 knots), when nothing moves." },
  progress: { name: "The bottom row", c: "40,100,255|0,170,230", text: "On both screens it fills as you go: from the last high or low to the next, or from the last slack to the next one, which is the violet LED at its end." },
};

function skyKind(f) {
  if (f & (COL.SUNRISE | COL.SUNSET)) return "sunEdge";
  if (f & (COL.MOONRISE | COL.MOONSET)) return "moonEdge";
  if (f & COL.SUN_UP) return "sunUp";
  if (f & COL.MOON_UP) return "moonUp";
  return "dark";
}

/** The kind of the LED at column x, row y (0 = top), or null for an unlit one in the bars. */
function kindAt(info, rgb, x, y) {
  const f = info.cols[x].flags;
  if (y === 0) return skyKind(f);
  const i = (y * 24 + x) * 3, r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
  if (r + g + b === 0) return null;
  if (y === 7 && (f & COL.SLACK) && info.current && b > g && r > g) return "slack";
  if ((f & COL.HIGH) && g > r && g > b) return "high";
  if ((f & COL.LOW) && r > g && b === 0) return "low";
  if (x === info.now) return "now";
  if (r > 0 && b > r) return "pulse";
  return "bar";
}

function keyList(el, onHover, kinds = KINDS) {
  const gamma = (s) => s.split(",").map((v) => Math.round(255 * Math.pow(v / 255, 1 / 2.2))).join(",");
  for (const [id, k] of Object.entries(kinds)) {
    const li = document.createElement("li");
    li.className = "k";
    li.tabIndex = 0;
    li.dataset.kind = id;
    const leds = document.createElement("span");
    leds.className = "leds";
    for (const c of (k.c || "0,0,0").split("|")) {
      const i = document.createElement("i");
      i.className = "led" + (k.c ? "" : " off");
      i.style.setProperty("--c", `rgb(${gamma(c)})`);
      leds.append(i);
    }
    const txt = document.createElement("span");
    txt.innerHTML = `<b></b><span></span>`;
    txt.querySelector("b").textContent = k.name;
    txt.querySelector("span").textContent = k.text;
    li.append(leds, txt);
    for (const ev of ["pointerenter", "focus"]) li.addEventListener(ev, () => onHover(id));
    for (const ev of ["pointerleave", "blur"]) li.addEventListener(ev, () => onHover(null));
    el.append(li);
  }
}

/** Brackets over the columns: when the sun is up, when the moon is, and when neither. */
function skyBrackets(el, info) {
  const up = [
    { name: "Sun up", cls: "sun", test: (f) => f & (COL.SUN_UP | COL.SUNRISE | COL.SUNSET) },
    { name: "Moon up", cls: "moon", test: (f) => f & (COL.MOON_UP | COL.MOONRISE | COL.MOONSET) },
    { name: "Neither", cls: "none", test: (f) => !(f & (COL.SUN_UP | COL.SUNRISE | COL.SUNSET | COL.MOON_UP | COL.MOONRISE | COL.MOONSET)) },
  ];
  el.replaceChildren();
  for (const k of up) {
    const row = document.createElement("div");
    row.className = `skyrow ${k.cls}`;
    for (let x = 0; x < 24;) {
      if (!k.test(info.cols[x].flags)) { x++; continue; }
      let e = x;
      while (e < 23 && k.test(info.cols[e + 1].flags)) e++;
      const s = document.createElement("span");
      s.style.gridColumn = `${x + 1} / ${e + 2}`;
      const b = document.createElement("b");
      b.textContent = k.name;
      s.append(b);
      s.title = `${k.name}: ${hourName(x)} to ${hourName((e + 1) % 24)}`;
      row.append(s);
      x = e + 1;
    }
    el.append(row);
  }
}

async function graph() {
  const core = await newClock();
  const fig = $("g-dev");
  $("g-still")?.remove();
  const canvas = plate(fig, "The clock's tide graph, live: today at Roche Harbor, one bar per hour");
  fig.prepend($("g-sky"));      // the brackets go over the case
  const tip = $("g-tip");
  let info = null, rgb = null, hoverKind = null, hoverLed = null, lastSky = "";

  const nowUtc = (now) => Date.now() / 1000;
  core.clock.show(MODE.graph, performance.now());
  run(core, canvas, nowUtc, (frame) => {
    rgb = frame;
    info = core.clock.cols();
    const sky = info.cols.map((c) => c.flags).join();
    if (sky !== lastSky) { lastSky = sky; skyBrackets($("g-sky"), info); }
    if (hoverKind) dimExcept(canvas, info, rgb, hoverKind);
    if (hoverLed) showTip(...hoverLed);
  });
  $("g-day").textContent = day(Date.now() / 1000);

  keyList($("g-key"), (id) => { hoverKind = id; });

  function showTip(x, y) {
    if (!info || !rgb) return;
    const k = kindAt(info, rgb, x, y), c = info.cols[x];
    const head = k ? KINDS[k].name : "Unlit";
    const lines = [`${hourName(x)} to ${hourName((x + 1) % 24)}`, `Tide at the middle of the hour: ${ft(c.ft)}`];
    if (info.current) lines.push(`Current: ${kn(c.kn)}`);
    tip.replaceChildren();
    const b = document.createElement("b");
    b.textContent = head;
    tip.append(b);
    for (const l of lines) { const s = document.createElement("span"); s.textContent = l; tip.append(s); }
    const box = canvas.getBoundingClientRect(), host = fig.getBoundingClientRect();
    const p = box.width / 24;
    const left = box.left - host.left + (x + 0.5) * p, top = box.top - host.top + (box.height - p * 8) / 2 + y * p;
    tip.hidden = false;
    tip.style.left = `${Math.max(tip.offsetWidth / 2, Math.min(host.width - tip.offsetWidth / 2, left))}px`;
    tip.style.top = `${top}px`;
  }
  function ledAt(e) {
    const box = canvas.getBoundingClientRect();
    const p = box.width / 24, oy = (box.height - p * 8) / 2;
    const x = Math.floor((e.clientX - box.left) / p), y = Math.floor((e.clientY - box.top - oy) / p);
    return x >= 0 && x < 24 && y >= 0 && y < 8 ? [x, y] : null;
  }
  canvas.addEventListener("pointermove", (e) => {
    hoverLed = ledAt(e);
    if (hoverLed) showTip(...hoverLed); else tip.hidden = true;
  });
  canvas.addEventListener("pointerleave", () => { hoverLed = null; tip.hidden = true; });
}

/** Darkens every LED that isn't of this kind, so the key's entry shows where it is. */
function dimExcept(canvas, info, rgb, kind) {
  const c = canvas.getContext("2d");
  const p = canvas.width / 24, oy = (canvas.height - p * 8) / 2;
  c.fillStyle = "rgba(5, 5, 5, 0.78)";
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 24; x++)
      if (kindAt(info, rgb, x, y) !== kind) c.fillRect(x * p, oy + y * p, p, p);
}

/* ---- the other screens, at points in the tide -------------------------------------- */

/** The tide's highs and lows from a day back to two days on. */
function events(core, from) {
  const out = [];
  for (let t = from - 86400, e; (e = core.pack.event(t)) && e.t < from + 2 * 86400; t = e.t + 60) out.push(e);
  return out;
}

// the examples are one fixed day, so the text never changes: 16 December 2026, from noon Pacific
const EXAMPLE_DAY = Date.UTC(2026, 11, 16, 20, 0) / 1000;

function examples(core) {
  const now = EXAMPLE_DAY;
  const ev = events(core, now);
  // one big tide: the lowest low in the first day, the next high well above it, and the low after that
  // (with mixed tides a subordinate station can have a "low" above the next "high", as NOAA predicts too)
  const lows = ev.filter((e) => !e.high && e.t > now - 86400 / 2 && e.t < now + 86400 / 2);
  const lo = lows.reduce((a, e) => (e.ft < a.ft ? e : a), lows[0]);
  const hi = ev.find((e) => e.high && e.t > lo.t && e.ft > lo.ft + 2) || ev.find((e) => e.high && e.t > lo.t);
  const lo2 = ev.find((e) => !e.high && e.t > hi.t) || lo;
  const at = (t) => ({ t, h: core.pack.height(t), rising: core.pack.height(t + 600) > core.pack.height(t) });
  const mid = (a, b) => Math.round((a + b) / 2);
  const ex = [];
  const level = (t, title) => {
    const s = at(t);
    const rows = Math.max(0, Math.min(8, (s.h + 4) / 1.75));
    ex.push({ mode: MODE.level, t, title,
      text: `${hm(t)}: the tide is ${ft(s.h)} and ${s.rising ? "rising" : "falling"}. The panel fills to the height of the water, ${rows.toFixed(1)} of its 8 rows (−4 ft at the bottom, +10 ft at the top), in ${s.rising ? "teal with an aqua surface: rising" : "deep blue with a bright blue surface: falling"}. The ripple moves ${s.rising ? "left, the way a rising tide runs in" : "right, the way a falling tide runs out"}.` });
  };
  level(lo.t + 1800, "Water level, just after low water");
  level(mid(lo.t, hi.t), "Water level, rising through mid-tide");
  level(hi.t - 1800, "Water level, nearly high");
  level(mid(hi.t, lo2.t), "Water level, falling");
  const evText = (t) => {
    const e = core.pack.event(t);
    return `${hm(t)}: the next tide is the ${e.high ? "high" : "low"} at ${hm(e.t)}, ${ft(e.ft)}. The time for 3 seconds, then the height for 3, beside three stacked chevrons ${e.high ? "in green pointing up" : "in blue pointing down"}, which step along faster the faster the water ${e.high ? "rises" : "falls"}. The bottom row fills from the last ${e.high ? "low" : "high"} to this ${e.high ? "high" : "low"}.`;
  };
  ex.push({ mode: MODE.event, t: mid(lo.t, hi.t), title: "Next tide: a high coming", text: evText(mid(lo.t, hi.t)) });
  ex.push({ mode: MODE.event, t: mid(hi.t, lo2.t), title: "Next tide: a low coming", text: evText(mid(hi.t, lo2.t)) });
  // the current at its strongest flood and ebb in the day
  const cur = [];
  for (let t = lo.t; t < lo2.t; t += 600) cur.push([t, core.pack.current(t)]);
  const flood = cur.reduce((a, c) => (c[1] > a[1] ? c : a), cur[0]), ebb = cur.reduce((a, c) => (c[1] < a[1] ? c : a), cur[0]);
  const curText = ([t, k]) => `${hm(t)}: ${k > 0 ? "flooding" : "ebbing"} at ${Math.abs(k).toFixed(1)} knots. The speed for 3 seconds, then the next slack water's time, ${hm(core.pack.slack(t, 86400).t)}, in violet for 3, beside three stacked chevrons ${k > 0 ? "in cyan pointing up, for the flood" : "in rose pointing down, for the ebb"}, faster for a stronger current. The bottom row fills from the last slack to the next, the violet LED at its end. A prediction for the station, not for navigation or diving; the screen is skipped without a current station.`;
  if (core.pack.hasCurrent()) {
    ex.push({ mode: MODE.current, t: flood[0], title: "Current now, on the flood", text: curText(flood) });
    ex.push({ mode: MODE.current, t: ebb[0], title: "Current now, on the ebb", text: curText(ebb) });
    const still = core.pack.slack(lo.t, 86400);
    ex.push({ mode: MODE.current, t: still.t, title: "Current now, at slack",
      text: `${hm(still.t)}: the current is turning. While it's under 0.2 knots the screen says = SLACK in violet and nothing moves.` });
  }
  ex.push({ mode: MODE.clock, t: now, title: "Clock and moon",
    text: "The time in cool white digits with a blinking colon, and the moon's phase beside it, lit as seen from the north: waxing on the right, waning on the left. 12 or 24 hours is set in the menu (12/24 HOUR); either part can be turned off on the setup page." });
  ex.push({ mode: -1, t: now, title: "Waiting for GPS",
    text: "From power-on until the GPS has its first fix: grey \"GPS\" and a blue dot with a fading tail. Usually a minute or two by a window. Once the clock has the time it keeps it; if it hasn't heard from GPS for 30 minutes, an amber dot pulses in the top right corner of every screen until GPS comes back." });
  return ex;
}

async function screens() {
  const core = await newClock();
  const waiting = await newClock();     // never has a fix
  const fig = $("s-dev");
  $("s-still")?.remove();
  const canvas = plate(fig, "The clock's display");
  const list = examples(core);
  const dots = $("s-dots");
  for (let i = 0; i < list.length; i++) {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("aria-label", list[i].title);
    b.addEventListener("click", () => go(i));
    dots.append(b);
  }

  // one loop draws whichever clock the example needs, on the example's time
  let cur = 0, start = 0, lastSec = 0;
  const t0 = performance.now();
  function frame(now) {
    if (!document.hidden) {
      const ex = list[cur], ms = 1000 + (now - t0);
      const c = ex.mode < 0 ? waiting : core;
      if (ex.mode >= 0) {
        const u = Math.floor(ex.t + (now - start) / 1000);
        if (u !== lastSec) { core.clock.gps(u, ms); lastSec = u; }
      }
      drawPanel(canvas, c.clock.render(ms, now), c.clock.brightness());
    }
    if (reduceMotion) setTimeout(() => requestAnimationFrame(frame), 1000);
    else requestAnimationFrame(frame);
  }
  function go(i) {
    cur = (i + list.length) % list.length;
    const ex = list[cur];
    start = performance.now();
    lastSec = 0;
    if (ex.mode >= 0) {
      core.clock.gps(ex.t, 1000 + (start - t0));
      core.clock.show(ex.mode, start);
    }
    $("s-title").textContent = ex.title;
    $("s-text").textContent = ex.text;
    $("s-count").textContent = `${cur + 1} of ${list.length}`;
    dots.querySelectorAll("button").forEach((b, k) => b.setAttribute("aria-current", String(k === cur)));
    canvas.setAttribute("aria-label", `The clock's display: ${ex.title}`);
  }

  $("s-prev").addEventListener("click", () => go(cur - 1));
  $("s-next").addEventListener("click", () => go(cur + 1));
  $("s-car").addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); go(cur - 1); }
    if (e.key === "ArrowRight") { e.preventDefault(); go(cur + 1); }
  });
  // a swipe on the panel
  let sx = null;
  canvas.addEventListener("pointerdown", (e) => { sx = e.clientX; });
  canvas.addEventListener("pointerup", (e) => {
    if (sx !== null && Math.abs(e.clientX - sx) > 40) go(cur + (e.clientX < sx ? 1 : -1));
    sx = null;
  });
  keyList($("s-key"), () => {}, SCREEN_KINDS);
  go(0);
  requestAnimationFrame(frame);
  $("s-car").hidden = false;
}


/* ---- the printable quick card: the graph at one fixed moment, with its parts named ---- */

async function quickCard() {
  const core = await newClock();
  const fig = $("qc-dev");
  const canvas = buildPlate(fig, "The tide graph at noon on 16 December 2026, with its parts named");
  const t = EXAMPLE_DAY, ms = 5000;
  core.clock.gps(t, ms);
  core.clock.show(MODE.graph, ms - 4000);
  const draw = () => {
    // drawn sharp for paper, whatever the screen
    canvas.width = Math.max(1200, Math.round((canvas.clientWidth || 600) * 2));
    canvas.height = Math.round(canvas.width / 3);
    core.clock.gps(t, ms);
    drawPanel(canvas, core.clock.render(ms, 1000), core.clock.brightness());
  };
  draw();
  addEventListener("beforeprint", draw);
  const rgb = core.clock.render(ms, 1000);
  const info = core.clock.cols();
  const lit = (x, y) => { const i = (y * 24 + x) * 3; return rgb[i] + rgb[i + 1] + rgb[i + 2] > 0; };
  const top = (x) => { for (let y = 1; y < 8; y++) if (lit(x, y)) return y; return 7; };
  const col = (test) => info.cols.findIndex((c) => test(c.flags));
  const calls = [];
  const add = (x, y, label, sub, up) => { if (x >= 0) calls.push({ x, y, label, sub, up }); };
  add(col((f) => f & COL.SUNRISE), 0, "sunrise", "", true);
  add(info.now, top(info.now), "now", "", true);
  // the moon where the row shows it: up, with the sun down (else the hour it rises)
  const moon = col((f) => (f & COL.MOON_UP) && !(f & (COL.SUN_UP | COL.SUNRISE | COL.SUNSET)));
  add(moon >= 0 ? moon : col((f) => f & COL.MOONRISE), 0, "moon up", "", true);
  const hi = col((f) => f & COL.HIGH);
  add(hi, top(hi), "high tide", "", true);
  if (info.current) add(col((f) => f & COL.SLACK), 7, "slack", "the current turns", false);
  const lo = col((f) => f & COL.LOW);
  add(lo, top(lo), "low tide", "", false);
  // the labels, each in the lowest tier where it doesn't touch its neighbours (measured, so any width works)
  const layer = document.createElement("div");
  layer.className = "qc-calls";
  layer.setAttribute("aria-hidden", "true");
  for (const c of calls) {
    const el = document.createElement("span");
    el.className = `qc-call ${c.up ? "up" : "down"}`;
    const b = document.createElement("b");
    b.textContent = c.label;
    if (c.sub) { const sm = document.createElement("small"); sm.textContent = c.sub; b.append(sm); }
    const line = document.createElement("i");
    el.append(b, line);
    el.style.left = `${((c.x + 0.5) / 24) * 100}%`;
    const ledY = ((c.y + 0.5) / 8) * 100;
    if (c.up) el.style.bottom = `${100 - ledY}%`; else el.style.top = `${ledY}%`;
    Object.assign(c, { el, b, line, ledY });
    layer.append(el);
  }
  canvas.parentElement.append(layer);
  // laid out once in the figure's own units (cqw: hundredths of its width), so print and any screen match
  let done = false;
  const place = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || done) return;
    done = true;
    const cq = (px) => `${((px / fig.clientWidth) * 100).toFixed(3)}cqw`;
    // the plate's edge is this far beyond the LEDs' window: room for the lines and labels is made past it
    const box = fig.querySelector(".plate").getBoundingClientRect(), win = canvas.getBoundingClientRect();
    const pad = { true: win.top - box.top, false: box.bottom - win.bottom };
    for (const up of [true, false]) {
      let room = 0;
      const placed = [];                     // {mid, half, tier}: no label on another, and no line through a label
      for (const c of calls.filter((k) => k.up === up).sort((a, b) => a.x - b.x)) {
        const mid = ((c.x + 0.5) / 24) * w, half = c.b.offsetWidth / 2 + 6;
        const fits = (t) => placed.every((o) => (o.tier === t ? Math.abs(o.mid - mid) >= o.half + half
          : o.tier < t ? Math.abs(o.mid - mid) >= o.half + 2         // my line passes their tier
          : Math.abs(o.mid - mid) >= half + 2));                     // their line passes mine
        let tier = 0;
        while (!fits(tier) && tier < 6) tier++;
        placed.push({ mid, half, tier });
        const beyond = 0.04 * w + tier * (c.b.offsetHeight + 0.01 * w);
        const toEdge = up ? (c.ledY / 100) * h : (1 - c.ledY / 100) * h;
        c.line.style.height = cq(toEdge + beyond);
        room = Math.max(room, beyond - pad[up] + c.b.offsetHeight + 10);
      }
      fig.style[up ? "marginTop" : "marginBottom"] = cq(Math.max(16, room));
    }
  };
  new ResizeObserver(place).observe(canvas);
  place();
  const names = calls.map((c) => c.label).join(", ");
  canvas.setAttribute("aria-label", `The tide graph at noon on 16 December 2026 at Roche Harbor, with these marked: ${names}`);
  $("qc-print").addEventListener("click", () => print());
}

graph().catch((e) => console.error(e));
quickCard().catch((e) => console.error(e));
screens().catch((e) => console.error(e));
