// Choose by looking: small panels on the setup page's screen and current-style
// cards, drawn by the clock's own code (a second simulated clock, apart from the
// preview's). Each card is drawn once, still; only the one under the pointer or
// with the keyboard focus moves, since each panel is 192 gradients a frame.
import { loadCore } from "./core.js";
import { buildPlate, drawPanel, fitCanvas } from "./panel.js";

const reduceMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const ALL = "graph,level,event,clock";        // firmware 1.6's; 1.7 adds current

export class Cards {
  /** A simulated clock for the cards. */
  static async create() {
    const c = new Cards();
    c.core = await loadCore();
    c.core.clock.init();
    c.t0 = performance.now();
    c.cards = [];
    c.utc = Math.floor(Date.now() / 1000);
    c.flow = "full";
    c.live = null;
    // does this build of the core draw the current-now screen (firmware 1.7)?
    c.hasCurrentScreen = !c.send("SET screens=graph,level,event,current,clock").startsWith("ERR");
    c.send(`SET screens=${c.hasCurrentScreen ? "graph,level,event,current,clock" : ALL} rotate=press`);
    return c;
  }

  /** One command to the cards' clock, answered at once: its reply line. */
  send(line) {
    let out = "";
    this.core.clock.send(line, (r) => { if (!out) out = r; });
    return out;
  }

  ms(now = performance.now()) { return Math.floor(1000 + now - this.t0); }

  /**
   * Adds a card: fig is the element the panel goes in, host the card (pointer and focus),
   * what {mode} for a screen or {flow} for a current style. Returns the card.
   */
  add(fig, host, what, label) {
    const canvas = buildPlate(fig, label);
    const card = { fig, host, canvas, ...what };
    new ResizeObserver(() => { fitCanvas(canvas); this.still(card); }).observe(canvas);
    const go = () => this.animate(card);
    const stop = () => { if (this.live === card && !host.matches(":hover") && !host.contains(document.activeElement)) this.live = null; };
    host.addEventListener("pointerenter", go);
    host.addEventListener("focusin", go);
    host.addEventListener("pointerleave", stop);
    host.addEventListener("focusout", () => setTimeout(stop, 0));
    this.cards.push(card);
    return card;
  }

  /** The station on the cards: the same file as the preview's, or null for the built-in one. */
  station(blob, crc) {
    if (!blob) { this.send("CLEAR"); return; }
    const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    this.send(`BEGIN ${blob.length} ${(crc >>> 0).toString(16).padStart(8, "0")}`);
    for (let off = 0; off < blob.length; off += 64) this.send(`DATA ${off} ${hex(blob.subarray(off, off + 64))}`);
    this.send("END");
  }

  /** The preview's settings (as GET gives them), but every screen on and no rotation. */
  settings(s) {
    const skip = new Set(["screens", "rotate", "screen", "lat", "lon", "budget", "limit"]);
    const parts = Object.entries(s).filter(([k, v]) => !skip.has(k) && v !== undefined).map(([k, v]) => `${k}=${v}`);
    // one at a time: a value this build doesn't take leaves the rest as they are
    for (const p of parts) this.send(`SET ${p}`);
    this.send(`SET lat=${s.lat ?? "48.649"} lon=${s.lon ?? "-123.130"}`);
    this.flow = s.flow || "full";
  }

  /** Puts the cards' clock in a card's state, at the preview's time. */
  pose(card, now) {
    const flow = card.flow || this.flow;
    if (flow !== this.posedFlow) { this.send(`SET flow=${flow}`); this.posedFlow = flow; }
    const mode = card.mode ?? 0;
    if (this.core.clock.mode() !== mode || this.posed !== card) this.core.clock.show(mode, this.ms(now) - 900);
    this.posed = card;
  }

  /** Draws one card, still. */
  still(card) {
    if (card.unsupported) { drawPanel(card.canvas, new Uint8Array(24 * 8 * 3), 25); return; }
    const now = performance.now();
    this.pose(card, now);
    this.core.clock.gps(this.utc, this.ms(now));
    drawPanel(card.canvas, this.core.clock.render(this.ms(now), now), this.core.clock.brightness());
  }

  /** Draws every card again (after a change of settings, station or time). */
  drawAll(utc = this.utc) {
    this.utc = Math.floor(utc);
    this.posedFlow = null;
    for (const c of this.cards) this.still(c);
  }

  animate(card) {
    if (card.unsupported) return;
    if (this.live === card) return;
    this.live = card;
    const start = performance.now(), utc0 = this.utc;
    let lastSec = 0;
    this.posed = null;
    const frame = (now) => {
      if (this.live !== card) { this.still(card); return; }
      if (!document.hidden) {
        this.pose(card, now);
        const u = utc0 + Math.floor((now - start) / 1000);
        if (u !== lastSec) { this.core.clock.gps(u, this.ms(now)); lastSec = u; }
        drawPanel(card.canvas, this.core.clock.render(this.ms(now), now), this.core.clock.brightness());
      }
      if (reduceMotion) setTimeout(() => requestAnimationFrame(frame), 1000);
      else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}
