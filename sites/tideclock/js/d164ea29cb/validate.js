// Checks a pack against NOAA's own predictions, as tidepack.py validate does:
// the core (core.wasm, the clock's own code) predicts, NOAA answers, and the
// differences must stay small. Same tests and thresholds as tidepack.py.
import { info as packInfo } from "./pack.js";

/**
 * Near a turn the water hardly moves, so its exact minute says little. A high, low or slack may be LATE_MIN or
 * more from NOAA's, up to FLAT_MIN, if at NOAA's own moment the height is within FLAT_FT of NOAA's, or the
 * current is under FLAT_KN (the clock itself says slack below 0.2 kn). A slack only one side has counts only
 * if the current gets past FLAT_KN there.
 */
export const LATE_MIN = 5, FLAT_MIN = 30, FLAT_FT = 0.05, FLAT_KN = 0.1;
const late = (seconds, flat) => Math.abs(seconds) >= LATE_MIN * 60 && !(flat && Math.abs(seconds) <= FLAT_MIN * 60);

const rms = (x) => (x.length ? Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length) : NaN);
const maxAbs = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const r = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

function monthSpan(y, m) {
  const start = Date.UTC(y, m - 1, 1) / 1000;
  return [start, Date.UTC(y, m, 1) / 1000];
}

export function defaultMonths(first, last) {
  const mid = Math.floor((first + last) / 2);
  return [...new Set([`${first}-06`, `${mid}-01`, `${last}-11`])].sort();
}

/** The core's predictions, as tools/cli/tidecli.c prints them. */
function six(core, a, b, fn) {
  const out = new Map();
  for (let t = a; t <= b; t += 360) out.set(t, fn(t));
  return out;
}
/** The core's maximum floods and ebbs in [a, b): [[t, knots, "flood"|"ebb"]], to 30 s. */
function maxima(core, a, b) {
  const out = [];
  const v = (t) => core.pack.current(t);
  let p0 = v(a - 300), p1 = v(a);
  for (let t = a; t < b; t += 300) {
    const p2 = v(t + 300);
    const flood = p1 > 0 && p1 >= p0 && p1 > p2, ebb = p1 < 0 && p1 <= p0 && p1 < p2;
    if (flood || ebb) {
      let lo = t - 300, hi = t + 300;                        // ternary search on the speed
      const s = (x) => (flood ? v(x) : -v(x));
      while (hi - lo > 30) {
        const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
        if (s(m1) < s(m2)) lo = m1; else hi = m2;
      }
      const tm = Math.round((lo + hi) / 2);
      out.push([tm, v(tm), flood ? "flood" : "ebb"]);
    }
    p0 = p1; p1 = p2;
  }
  return out;
}

/** Highs and lows as at the station itself: the file's own "exact spot" shift and factor taken out again. */
function hilo(core, a, b, shift = 0, factor = 1) {
  const out = [];
  for (let t = a + shift, e; (e = core.pack.event(t)) && e.t - shift <= b; t = e.t) out.push([e.t - shift, e.ft / factor, e.high ? "H" : "L"]);
  return out;
}
/** The strongest current between two moments, either way. */
function strongest(core, a, b) {
  let out = 0;
  for (let t = a; t <= b; t += 120) out = Math.max(out, Math.abs(core.pack.current(t)));
  return out;
}
function slacks(core, a, b) {
  const out = [];
  for (let t = a, s; t < b && (s = core.pack.slack(t, b - t)); t = s.t + 60) out.push(s.t);
  return out;
}

/**
 * {passed, tide: {...}, current: {...}|null, skipped: [...], months}.
 * NOAA has predictions only for some years ahead; months outside them are skipped.
 * only: "tide" or "current" checks that half alone (tools/stationdata.mjs: a file
 * passes when both halves do, so each station needs checking once, not in every pair);
 * the other half is null. events: a harmonic station too is compared at NOAA's highs, lows, slacks
 * and maxima alone, as a subordinate one always is, to the same limits: one small request a month.
 */
export async function validate(noaa, core, blob, { months = null, progress = () => {}, only = null, events = false } = {}) {
  const inf = packInfo(blob);
  const why = core.pack.load(blob);
  if (why) throw new Error(`The clock's code refuses this file: ${why}`);
  const [first, last] = inf.years;
  months = months || defaultMonths(first, last);
  const sub = events || inf.tide.kind === "subordinate";
  // NOAA predicts for the station, not for the owner's spot: compare before that adjustment
  const shift = (inf.site?.offset_min || 0) * 60, factor = inf.site?.height_factor || 1;
  const tide = { height: [], time_min: [], events: 0, missing: 0, extra: 0, late: 0 };
  const cur = inf.current && only !== "tide"
    ? { kn: [], slack_min: [], slack_missing: 0, slack_extra: 0, late: 0, lost: 0, added: 0, max_min: [], max_kn: [], max_missing: 0 }
    : null;
  const ownCur = inf.current?.kind !== "subordinate", subCur = events || !ownCur;
  const skipped = [];
  for (const ym of months) {
    const [y, m] = ym.split("-").map(Number);
    progress(`Comparing ${ym} with NOAA's predictions`);
    const [start, end] = monthSpan(y, m);
    if (!(y >= first && y <= last)) { skipped.push(`${ym}: outside the file's years`); continue; }
    const hl = only === "current" ? [] : await noaa.tidePredictions(inf.tide.id, "hilo", y, m);
    if (hl === null) { skipped.push(`${ym}: NOAA has no predictions`); continue; }
    if (!sub && only !== "current") {
      const theirs = (await noaa.tidePredictions(inf.tide.id, "6", y, m)) || [];
      const mine = six(core, start, end - 360, (t) => core.pack.height(t + shift) / factor);
      for (const [t, v] of theirs) if (mine.has(t)) tide.height.push(mine.get(t) - v);
    }
    const ev = only === "current" ? [] : hilo(core, start - 6 * 3600, end + 6 * 3600, shift, factor);
    const used = new Set();
    for (const [t, v, k] of hl) {
      let best = null;
      ev.forEach(([u, , kk], i) => {
        if (kk === k && Math.abs(u - t) <= 7200 && (!best || Math.abs(u - t) < best[0])) best = [Math.abs(u - t), i];
      });
      if (!best) { tide.missing++; continue; }
      const i = best[1];
      used.add(i);
      tide.time_min.push((ev[i][0] - t) / 60);
      if (late(ev[i][0] - t, Math.abs(core.pack.height(t + shift) / factor - v) <= FLAT_FT)) tide.late++;
      if (sub) tide.height.push(ev[i][1] - v);
    }
    tide.events += hl.length;
    if (hl.length) {
      tide.extra += ev.filter(([u], i) => u >= hl[0][0] && u <= hl[hl.length - 1][0] && !used.has(i)).length;
    }
    if (cur) {
      const c = inf.current;
      // NOAA has 6-minute currents only for harmonic stations; a subordinate one has only its events
      const theirs = subCur ? null : await noaa.currentPredictions(c.id, c.bin, y, m);
      if (theirs) {
        const mine = six(core, start, end - 360, (t) => core.pack.current(t));
        for (const [t, v] of theirs) if (mine.has(t)) cur.kn.push(mine.get(t) - v);
      }
      const evs = (await noaa.currentEvents(c.id, c.bin, y, m)) || [];
      const mx = evs.filter(([, , k]) => k === "flood" || k === "ebb");
      if (mx.length) {
        const ours = maxima(core, start - 3 * 3600, end + 3 * 3600);
        for (const [t, kn, k] of mx) {
          let best = null;
          for (const [u, w, kk] of ours) if (kk === k && Math.abs(u - t) <= 7200 && (!best || Math.abs(u - t) < Math.abs(best[0] - t))) best = [u, w];
          if (!best) { cur.max_missing++; continue; }
          cur.max_min.push((best[0] - t) / 60);
          cur.max_kn.push(best[1] - kn);
        }
      }
      const ts = evs.filter(([, , k]) => k === "slack").map(([t]) => t);
      if (ts && ts.length) {
        const ours = slacks(core, start, end);
        const u2 = new Set();
        for (const t of ts) {
          let best = null;
          ours.forEach((u, i) => {
            if (Math.abs(u - t) <= 3600 && (!best || Math.abs(u - t) < best[0])) best = [Math.abs(u - t), i];
          });
          const weak = Math.abs(core.pack.current(t)) < FLAT_KN;
          if (!best) { cur.slack_missing++; if (!weak) cur.lost++; continue; }
          u2.add(best[1]);
          cur.slack_min.push((ours[best[1]] - t) / 60);
          if (late(ours[best[1]] - t, weak)) cur.late++;
        }
        ours.forEach((u, i) => {
          if (u < ts[0] || u > ts[ts.length - 1] || u2.has(i)) return;
          cur.slack_extra++;
          // the weaker of the runs either side of it: that's the turn NOAA leaves out
          const runs = [[ours[i - 1], u], [u, ours[i + 1]]].filter(([x, y]) => x && y).map(([x, y]) => strongest(core, x, y));
          if (!(Math.min(...runs) < FLAT_KN)) cur.added++;
        });
      }
    }
  }
  const summary = only === "current" ? null : {
    height_rms_ft: r(rms(tide.height), 4), height_max_ft: r(maxAbs(tide.height), 4),
    time_rms_min: r(rms(tide.time_min), 2), time_max_min: r(maxAbs(tide.time_min), 2),
    events: tide.events, missing: tide.missing, extra: tide.extra, late: tide.late, six_minute: !sub,
  };
  let passed = !summary || (summary.height_rms_ft < 0.1 && summary.late === 0
    && summary.missing <= 2 && summary.extra <= 2 && tide.events > 0);
  let current = null;
  if (cur) {
    current = {
      rms_kn: r(rms(cur.kn), 4), max_kn: r(maxAbs(cur.kn), 4), samples: cur.kn.length,
      slacks: cur.slack_min.length, slack_rms_min: r(rms(cur.slack_min), 2),
      slack_max_min: r(maxAbs(cur.slack_min), 2),
      slack_missing: cur.slack_missing, slack_extra: cur.slack_extra, late: cur.late, lost: cur.lost, added: cur.added,
      maxima: cur.max_min.length, max_time_rms_min: r(rms(cur.max_min), 2), max_time_max_min: r(maxAbs(cur.max_min), 2),
      max_speed_rms_kn: r(rms(cur.max_kn), 3), max_speed_max_kn: r(maxAbs(cur.max_kn), 3), max_missing: cur.max_missing,
      six_minute: !subCur,
    };
    passed = passed && cur.slack_min.length > 0
      && cur.late === 0 && cur.lost <= 2 && cur.added <= 2;
    // a harmonic station is checked every 6 minutes; a subordinate one at its maxima
    // (the time of a harmonic station's maximum isn't held against it, here as there: some are flat for an hour)
    if (subCur) passed = passed && cur.max_kn.length > 0 && rms(cur.max_kn) < 0.1 && (ownCur || current.max_time_rms_min < 10);
    else passed = passed && cur.kn.length > 0 && rms(cur.kn) < 0.1;
  }
  return { pack: inf, months, skipped, tide: summary, current, passed };
}
