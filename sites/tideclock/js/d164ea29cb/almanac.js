// What makes a date worth looking up, a month at a time, for the preview's
// calendar (calendar.js): full and new moons, the month's highest high and
// lowest low tide and strongest current at the station, equinoxes and
// solstices, and daylight-saving changes. Tides, currents and the moon's phase
// are worked out by the clock's own code (core.wasm); the sun's longitude from
// astro.js, the same astronomy the station files are built with.
// web/test/almanac.test.mjs checks them against the US Naval Observatory's and
// NOAA's published times.
import { loadCore } from "./core.js";
import { meanLongitudes } from "./astro.js";
import { zoneOffsetMin } from "./setup-model.js";

/** The kinds, the most interesting first: a day's cell has room for two. */
export const KINDS = {
  full: "Full moon",
  new: "New moon",
  high: "Highest tide of the month",
  low: "Lowest tide of the month",
  season: "Equinox or solstice",
  current: "Strongest current of the month",
  dst: "Daylight saving changes",
};
const ORDER = Object.keys(KINDS);

const DAY = 86400;
const mod = (a, n) => ((a % n) + n) % n;

/** The start of a local day in seconds UTC, in a US zone or UTC. month 1..12; day may run past the month's end. */
export function dayStart(y, month, day, tz) {
  const guess = Date.UTC(y, month - 1, day) / 1000;
  const t = guess - zoneOffsetMin(guess, tz) * 60;
  return guess - zoneOffsetMin(t, tz) * 60;
}
export const daysIn = (y, month) => new Date(Date.UTC(y, month, 0)).getUTCDate();

/** Where a function that rises through zero does so in [a, b], to the second. */
function root(f, a, b) {
  for (let i = 0; i < 40 && b - a > 1; i++) {
    const m = (a + b) / 2;
    if (f(m) > 0) b = m; else a = m;
  }
  return Math.round((a + b) / 2);
}

/** The sun's apparent longitude of date, degrees (good to about 0.01). */
export function sunLongitude(t) {
  const [, h, , N, p1] = meanLongitudes(t);
  const g = ((h - p1) * Math.PI) / 180;
  const T = (t - Date.UTC(2000, 0, 1, 12) / 1000) / DAY / 36525;
  const centre = (1.914602 - 0.004817 * T) * Math.sin(g) + (0.019993 - 0.000101 * T) * Math.sin(2 * g) + 0.000289 * Math.sin(3 * g);
  return mod(h + centre - 0.00569 - 0.00478 * Math.sin((N * Math.PI) / 180), 360);
}

const SEASONS = { 3: [0, "Spring equinox"], 6: [90, "Summer solstice"], 9: [180, "Autumn equinox"], 12: [270, "Winter solstice"] };

export class Almanac {
  static async create(bytes) {
    const a = new Almanac();
    a.core = await loadCore(bytes);
    a.cache = new Map();
    a.key = "";
    return a;
  }

  /** The station: its file, and whether its current counts (the default station has none). */
  station(key, blob, { current = true } = {}) {
    if (key === this.key) return;
    const why = blob ? this.core.pack.load(blob) : "no station file";
    if (why) throw new Error(why);
    this.key = key;
    this.hasCurrent = current && this.core.pack.hasCurrent();
    this.cache.clear();
  }

  /** A month's events in time order: [{kind, t, day, ...}]. tz: the browser's name for the clock's zone. */
  month(y, month, tz) {
    const key = `${y}-${month}|${tz}`;
    if (!this.cache.has(key)) this.cache.set(key, this.work(y, month, tz));
    return this.cache.get(key);
  }

  work(y, month, tz) {
    const a = dayStart(y, month, 1, tz), b = dayStart(y, month, daysIn(y, month) + 1, tz);
    const out = [];
    const add = (kind, t, more = {}) => {
      if (t < a || t >= b) return;
      out.push({ kind, t, day: new Date((t + zoneOffsetMin(t, tz) * 60) * 1000).getUTCDate(), ...more });
    };
    this.moons(a, b, add);
    this.tides(a, b, add);
    if (this.hasCurrent) this.strongest(a, b, add);
    const s = SEASONS[month];
    if (s) add("season", root((t) => mod(sunLongitude(t) - s[0] + 180, 360) - 180, a, b), { name: s[1] });
    for (let d = 1; d <= daysIn(y, month); d++) {
      const from = dayStart(y, month, d, tz), len = dayStart(y, month, d + 1, tz) - from;
      if (len !== DAY) add("dst", from + 2 * 3600, { starts: len < DAY });
    }
    return out.sort((p, q) => p.t - q.t);
  }

  /** New and full moons: the moon's elongation from the sun, as the clock draws its phase. */
  moons(a, b, add) {
    const e = (t) => this.core.pack.elongation(t);           // 0 new, 0.5 full
    for (const [kind, at] of [["new", 0], ["full", 0.5]]) {
      const f = (t) => mod(e(t) - at + 0.5, 1) - 0.5;
      for (let t = a; t < b; t += DAY) if (f(t) <= 0 && f(t + DAY) > 0 && f(t + DAY) - f(t) < 0.1) add(kind, root(f, t, t + DAY));
    }
  }

  tides(a, b, add) {
    let hi = null, lo = null;
    for (let t = a - 1, e; (e = this.core.pack.event(t)) && e.t < b; t = e.t) {
      if (e.high) { if (!hi || e.ft > hi.ft) hi = e; } else if (!lo || e.ft < lo.ft) lo = e;
    }
    if (hi) add("high", hi.t, { ft: hi.ft });
    if (lo) add("low", lo.t, { ft: lo.ft });
  }

  strongest(a, b, add) {
    const v = (t) => this.core.pack.current(t);
    let at = a, best = 0;
    for (let t = a; t < b; t += 600) if (Math.abs(v(t)) > Math.abs(best)) { best = v(t); at = t; }
    const mid = at;
    for (let t = mid - 600; t <= mid + 600; t += 60) if (t >= a && t < b && Math.abs(v(t)) > Math.abs(best)) { best = v(t); at = t; }
    if (best) add("current", at, { kn: best });
  }
}

/** One event in words: "Highest tide of the month: 8.1 ft at 4:52 PM". time: (t) -> "4:52 PM". */
export function eventText(e, time) {
  switch (e.kind) {
    case "high": case "low": return `${KINDS[e.kind]}: ${e.ft.toFixed(1).replace("-", "−")} ft at ${time(e.t)}`;
    case "current": return `${KINDS.current}: ${Math.abs(e.kn).toFixed(1)} knots, ${e.kn > 0 ? "flood" : "ebb"}, at ${time(e.t)}`;
    case "season": return `${e.name}, about ${time(e.t)}`;
    case "dst": return e.starts ? "Clocks go forward an hour at 2 AM" : "Clocks go back an hour at 2 AM";
    default: return `${KINDS[e.kind]}, about ${time(e.t)}`;
  }
}

/** A day's events, the most interesting first. */
export const ofDay = (events, day) => events.filter((e) => e.day === day).sort((p, q) => ORDER.indexOf(p.kind) - ORDER.indexOf(q.kind));
