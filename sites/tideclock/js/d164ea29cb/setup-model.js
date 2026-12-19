// The setup page's rules that need no page: what INFO says, how many changes aren't saved, the link a phone
// copies for a computer, and the preview's time of day. Node runs these in
// web/test/setup-model.test.mjs.
import { parseSettings } from "./link.js";

// The screens in the order the clock rotates through them and lists them in `screens=`
// (settings_screen_order in core/settings.c).
export const SCREEN_TOKENS = ["graph", "level", "event", "current", "clock"];

/**
 * What INFO says. Firmware 1.6 and earlier: `station=<id>|built-in current=<id>|- years=a-b
 * source=… seq=… settings=saved|unsaved|default`. Firmware 1.7 adds `bin=<n>|-` (the
 * current's depth bin), `offset=<signed minutes>` and `factor=<decimal>` (the station
 * file's "Adjust for your exact spot"; 1.7 writes offset=-12 or 5, factor=1 or 0.95,
 * and for the built-in station bin=- offset=0 factor=1); bin, offset and factor are undefined when the
 * clock doesn't say them.
 */
export function parseInfo(text) {
  const kv = parseSettings(text || "");
  const years = /^(\d{4})-(\d{4})$/.exec(kv.years || "");
  const int = (v) => (/^[+-]?\d+$/.test(v) ? parseInt(v, 10) : undefined);
  const out = {
    station: kv.station ?? null,
    builtIn: !kv.station || kv.station === "built-in",
    current: kv.current && kv.current !== "-" ? kv.current : null,
    years: years ? [+years[1], +years[2]] : null,
    source: kv.source ?? null,
    seq: kv.seq ?? null,
    settings: kv.settings ?? null,
    bin: undefined, offset: undefined, factor: undefined,
  };
  if ("bin" in kv) out.bin = kv.bin === "-" ? null : int(kv.bin);
  if ("offset" in kv) out.offset = int(kv.offset);
  if ("factor" in kv && /^[+-]?\d+(\.\d+)?$/.test(kv.factor)) out.factor = parseFloat(kv.factor);
  // all three said: the preview can rebuild exactly the clock's station file
  out.exact = out.offset !== undefined && out.factor !== undefined && (out.bin !== undefined || !out.current);
  return out;
}

// Settings that change together count as one change.
const PAIRS = [["lat", "lon"], ["min_ft", "max_ft"], ["sun", "moon"]];

/** How many changes these keys are: a pair counts once. */
export function countKeys(keys) {
  let count = keys.length;
  for (const pair of PAIRS) if (pair.every((k) => keys.includes(k))) count -= pair.length - 1;
  return count;
}

/** The changes from base to now: {count, keys}. Only keys both have count (a clock may not know a key). */
export function changes(base, now) {
  const keys = Object.keys(now).filter((k) => k in base && String(base[k]) !== String(now[k]));
  return { count: countKeys(keys), keys };
}

/** The settings in base that now has changed: the change that puts them back. */
export function revertChange(base, now) {
  return Object.fromEntries(changes(base, now).keys.map((k) => [k, base[k]]));
}

/* ---- the link a phone copies for a computer -------------------------------------------- */

// Display settings that may travel in a link. Never the location (lat, lon), nor the
// supply settings that are only for USB (budget, limit).
export const LINK_KEYS = ["screens", "screen", "rotate", "graph", "past", "zone", "sun", "moon", "slack", "flow",
  "partial", "text", "time", "phase", "clock", "brightness", "night", "night_pct", "stale", "min_ft", "max_ft", "mark"];

/**
 * The link's # part: the display settings that differ from the defaults or were chosen by
 * hand (`chosen`: a value that only happens to be this page's default must still reach a clock
 * with another), less `skip`, and the station choice. "" for nothing.
 */
export function encodeLink(settings, defaults, { chosen = [], skip = [], station = null } = {}) {
  const p = new URLSearchParams();
  const by = new Set(chosen), not = new Set(skip);
  for (const k of LINK_KEYS) {
    if (settings[k] === undefined) continue;
    if (by.has(k) || (!not.has(k) && String(settings[k]) !== String(defaults[k]))) p.set(k, settings[k]);
  }
  if (station?.tide) {
    p.set("tide", station.tide);
    if (station.current) {
      p.set("current", station.current);
      if (station.bin != null) p.set("bin", station.bin);
    }
    if (station.offset) p.set("shift", station.offset);
    if (station.factor && station.factor !== 1) p.set("factor", station.factor);
  }
  const s = p.toString().replaceAll("%2C", ",");
  return s ? `#set&${s}` : "";
}

const linkParams = (hash) => {
  const h = String(hash || "").replace(/^#/, "");
  return h.startsWith("set&") ? new URLSearchParams(h.slice(4)) : null;
};

/** The settings in a link's # part, or null if it carries none. Unknown keys and odd values are dropped. */
export function decodeLink(hash) {
  const out = {};
  for (const [k, v] of linkParams(hash) ?? []) {
    if (LINK_KEYS.includes(k) && /^[A-Za-z0-9.,+-]{1,40}$/.test(v)) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The station choice in a link's # part: {tide, current, bin, offset, factor}, or null for none
 * (links made before they carried one). Anything that isn't a plain id or a number in range makes
 * the whole choice {bad: true}: half a station choice is worse than none.
 */
export function decodeStation(hash) {
  const p = linkParams(hash);
  if (!p || !["tide", "current", "bin", "shift", "factor"].some((k) => p.has(k))) return null;
  const bad = { bad: true };
  const tide = p.get("tide") ?? "", current = p.get("current");
  if (!/^[A-Za-z0-9]{4,12}$/.test(tide)) return bad;
  if (current !== null && !/^[A-Za-z0-9_-]{3,12}$/.test(current)) return bad;
  const num = (k, re, lo, hi, none) => {
    if (!p.has(k)) return none;
    const v = p.get(k), n = Number(v);
    return re.test(v) && n >= lo && n <= hi ? n : NaN;
  };
  const bin = num("bin", /^\d{1,3}$/, 0, 255, null);
  const offset = num("shift", /^-?\d{1,3}$/, -720, 720, 0);
  const factor = num("factor", /^\d(\.\d{1,3})?$/, 0.1, 5, 1);
  if ([bin, offset, factor].some(Number.isNaN) || (bin !== null && current === null)) return bad;
  return { tide, current, bin, offset, factor };
}

/* ---- the preview's time of day ---------------------------------------------------------- */

// The clock's time zones (core/tz.c), as the browser names them.
export const ZONE_TZ = { PT: "America/Los_Angeles", MT: "America/Denver", AZ: "America/Phoenix", CT: "America/Chicago",
  ET: "America/New_York", AKT: "America/Anchorage", HT: "Pacific/Honolulu", UTC: "UTC" };

/** Minutes the zone is ahead of UTC at that moment. */
export function zoneOffsetMin(utc, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })
    .formatToParts(new Date(utc * 1000)).filter((p) => p.type !== "literal").map((p) => [p.type, +p.value]));
  const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) / 1000;
  return Math.round((local - Math.floor(utc / 60) * 60) / 60);
}

/** Minutes since local midnight (0..1439). */
export function localMinute(utc, tz) {
  const m = Math.floor(utc / 60) + zoneOffsetMin(utc, tz);
  return ((m % 1440) + 1440) % 1440;
}

/** The moment that is `minute` past local midnight, on utc's local day. */
export function atLocalMinute(utc, tz, minute) {
  const midnightLocal = Math.floor((Math.floor(utc / 60) + zoneOffsetMin(utc, tz)) / 1440) * 1440;
  let t = (midnightLocal + minute) * 60 - zoneOffsetMin(utc, tz) * 60;
  t = (midnightLocal + minute) * 60 - zoneOffsetMin(t, tz) * 60;      // the day daylight saving changes
  return t;
}

/** "2:20 PM" or "14:20". */
export function clockText(minute, h24 = false) {
  const h = Math.floor(minute / 60), m = String(minute % 60).padStart(2, "0");
  return h24 ? `${String(h).padStart(2, "0")}:${m}` : `${(h + 11) % 12 + 1}:${m} ${h < 12 ? "AM" : "PM"}`;
}
