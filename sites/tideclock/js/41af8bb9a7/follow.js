// The preview follows the connected clock's station: INFO gives its ids (and,
// from firmware 1.7, the current's depth and the site adjustment), and this
// rebuilds the same station file from NOAA, as the station builder does, for
// this year to the last NOAA predicts. Kept in the browser's storage, so the next visit needs no NOAA.
import { build } from "./pack.js";

const b64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * The station file for what INFO says (parseInfo), or null for the firmware's default one.
 * Returns {blob, key}. Throws when NOAA can't be reached and nothing is stored.
 */
export async function packForInfo(noaa, inf, { storage = null, year = new Date().getUTCFullYear(), progress } = {}) {
  if (inf.builtIn || !inf.station) return null;
  const bin = inf.current ? inf.bin : null;
  const offset = inf.offset ?? 0, factor = inf.factor ?? 1;
  const key = `tideclock-pack2:${inf.station}|${inf.current ?? "-"}|${bin ?? "-"}|${offset}|${factor}|${year}`;
  try {
    const kept = storage?.getItem(key);
    if (kept) return { blob: unb64(kept), key };
  } catch { /* storage refused: build it */ }
  const { blob } = await build(noaa, {
    tide: inf.station, current: inf.current, bin, first: year, last: 2099,
    siteOffsetMin: offset, siteFactor: factor, created: Date.UTC(year, 0, 1) / 1000, progress,
  });
  try { storage?.setItem(key, b64(blob)); } catch { /* full: fine, it's rebuilt next time */ }
  return { blob, key };
}
