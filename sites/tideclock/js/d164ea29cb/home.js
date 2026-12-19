// The home page: whether this browser can reach the clock, and a live clock in
// the hero. The clock is the firmware's own code (core.wasm) with its default
// settings and the sample station (Roche Harbor, with Spieden Channel's
// current), on the real time. The still picture stays if it can't start.
import { showBrowserBanner } from "./browser.js";
import { loadCore } from "./core.js";
import { Link, SimTransport } from "./link.js";
import { crc32, SITE } from "./pack.js";
import { buildPlate, drawPanel, fitCanvas } from "./panel.js";

showBrowserBanner(document.getElementById("browser-banner"));

const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

async function start() {
  const core = await loadCore();
  core.clock.init();
  const sim = new Link(new SimTransport(core));
  const res = await fetch(new URL("./sample.tpk", import.meta.url));
  if (!res.ok) throw new Error(`sample.tpk: HTTP ${res.status}`);
  const sample = new Uint8Array(await res.arrayBuffer());
  await sim.push(sample, crc32(sample));
  await sim.set({ lat: SITE.lat.toFixed(3), lon: SITE.lon.toFixed(3) });

  const fig = $("dev");
  $("dev-still").remove();
  const canvas = buildPlate(fig, "The clock's LED panel, live: today's tide and current at Roche Harbor");
  new ResizeObserver(() => fitCanvas(canvas)).observe(canvas);
  fitCanvas(canvas);
  // only the screens the default settings show (every one, since firmware 1.4)
  const on = new Set(((await sim.get()).screens || "").split(","));
  const names = ["graph", "level", "event", "clock", "current"];      // the clock's mode numbers (current: 1.7)
  for (const b of $("dev-screens").querySelectorAll("button")) b.hidden = !on.has(names[+b.dataset.mode]);
  $("dev-controls").hidden = false;

  let lastSec = 0, mode = -1, lastNow = 0;
  const t0 = performance.now(), utc0 = Date.now() / 1000;
  function frame(now) {
    lastNow = now;
    if (!document.hidden) {
      const ms = 1000 + (now - t0);
      const utc = Math.floor(utc0 + (now - t0) / 1000);
      if (utc !== lastSec) { core.clock.gps(utc, ms); lastSec = utc; }
      drawPanel(canvas, core.clock.render(ms, now), core.clock.brightness());
      const m = core.clock.mode();
      if (m !== mode) {
        mode = m;
        for (const b of $("dev-screens").querySelectorAll("button")) b.setAttribute("aria-pressed", String(+b.dataset.mode === m));
      }
    }
    if (reduceMotion) setTimeout(() => requestAnimationFrame(frame), 1000);
    else requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  $("dev-screens").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    // at the last frame's time: one after the next frame's would read as a screen up for weeks, and rotate on
    if (b) core.clock.show(+b.dataset.mode, lastNow || performance.now());
  });

  // the clock's one button: a press for the next screen, a hold for the menu
  const btn = $("dev-button");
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
  requestAnimationFrame(tick);
}

start().catch(() => { /* the still picture stays */ });
