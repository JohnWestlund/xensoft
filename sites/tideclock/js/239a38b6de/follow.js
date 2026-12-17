// The preview follows the connected clock's station: INFO gives its ids (and,
// from firmware 1.7, the current's depth and the site adjustment), and this
// rebuilds the same station file from NOAA, as the station builder does, for
// this year and next. Kept in the browser's storage, so the next visit needs no NOAA.
import { build } from "./pack.js";

const b64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The shallowest depth NOAA lists for a current station: what the station builder chooses first. */
export async function firstBin(noaa, id) {
  const bins = (await noaa.currentListing()).filter((s) => s.id === id)
    .map((s) => ({ bin: parseInt(s.currbin, 10), depth: s.depth != null ? parseFloat(s.depth) : null }));
  bins.sort((a, b) => (a.depth == null) - (b.depth == null) || (a.depth ?? 0) - (b.depth ?? 0));
  return bins[0]?.bin ?? null;
}

/**
 * The station file for what INFO says (parseInfo), or null for the built-in station.
 * Returns {blob, key, assumed}: assumed lists what the clock didn't say and was guessed
 * ("depth": NOAA's first bin; "adjust": no site adjustment). Throws when NOAA can't be reached
 * and nothing is stored.
 */
export async function packForInfo(noaa, inf, { storage = null, year = new Date().getUTCFullYear(), progress } = {}) {
  if (inf.builtIn || !inf.station) return null;
  const assumed = [];
  let bin = null;
  if (inf.current) {
    bin = inf.bin;
    if (bin == null) {
      bin = await firstBin(noaa, inf.current);
      if (bin == null) throw new Error(`NOAA doesn't list the current station ${inf.current}`);
      assumed.push("depth");
    }
  }
  if (inf.offset === undefined || inf.factor === undefined) assumed.push("adjust");
  const offset = inf.offset ?? 0, factor = inf.factor ?? 1;
  const key = `tideclock-pack:${inf.station}|${inf.current ?? "-"}|${bin ?? "-"}|${offset}|${factor}|${year}`;
  try {
    const kept = storage?.getItem(key);
    if (kept) return { blob: unb64(kept), key, assumed };
  } catch { /* storage refused: build it */ }
  const { blob } = await build(noaa, {
    tide: inf.station, current: inf.current, bin, first: year, last: Math.min(year + 1, 2099),
    siteOffsetMin: offset, siteFactor: factor, created: Date.UTC(year, 0, 1) / 1000, progress,
  });
  try { storage?.setItem(key, b64(blob)); } catch { /* full: fine, it's rebuilt next time */ }
  return { blob, key, assumed };
}
