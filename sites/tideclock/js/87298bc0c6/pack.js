// Station files ("packs", format in core/pack.h): finding stations, building
// a pack, reading one back. A port of tools/tidepack.py search/build/info that
// gives the same bytes (web/test/pack.test.mjs builds both and compares).
import { yearTable } from "./astro.js";
import { NoaaError } from "./noaa.js";

export const SITE = { lat: 48.649, lon: -123.130 };   // Cactus Islands, WA
export const MAX_PACK = 16128;                        // a flash slot (16 KB) less its header row
const NAME = 64;                                      // name field: 63 characters and a NUL
const RECORD = NAME + 12 + 12;

export class PackError extends Error {}

export function miles(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const p1 = lat1 * r, p2 = lat2 * r;
  const a = Math.sin((p2 - p1) / 2) ** 2
    + Math.cos(p1) * Math.cos(p2) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(a));
}

const round2 = (x) => Math.round(x * 100) / 100;

/**
 * The stations nearest a place: {tide: [...], current: [...]}, nearest first. One the clock
 * can't use says why in `unsupported`; a current's depths that can't be used are in `badBins`.
 */
export async function search(noaa, lat, lon, count = 12) {
  const tides = (await noaa.tideListing()).map((s) => ({
    id: s.id, name: s.name, lat: +s.lat, lon: +s.lng,
    miles: round2(miles(lat, lon, +s.lat, +s.lng)),
    kind: s.type === "R" ? "harmonic" : "subordinate",
    reference: s.reference_id || null,
    ...(s.unusable ? { unsupported: s.unusable } : {}),
  }));
  const names = new Map(tides.map((t) => [t.id, t.name]));
  for (const t of tides) if (t.reference) t.referenceName = names.get(t.reference) || null;
  tides.sort((a, b) => a.miles - b.miles);
  const currents = new Map();
  const rows = await noaa.currentListing(), curNames = new Map(rows.map((s) => [s.id, s.name]));
  for (const s of rows) {
    if (!currents.has(s.id)) {
      currents.set(s.id, {
        id: s.id, name: s.name, lat: +s.lat, lon: +s.lng,
        miles: round2(miles(lat, lon, +s.lat, +s.lng)),
        // H: harmonic; S: subordinate (predicted from another station); W: neither constants nor a reference
        kind: s.type === "H" ? "harmonic" : s.type === "S" ? "subordinate" : "none", bins: [], badBins: [],
        ...(s.reference ? { referenceName: curNames.has(s.reference) ? `${curNames.get(s.reference)} (${s.reference})` : s.reference } : {}),
      });
    }
    const c = currents.get(s.id);
    (s.unusable ? c.badBins : c.bins).push({
      bin: parseInt(s.currbin, 10),
      depth_ft: s.depth != null ? parseFloat(s.depth) : null,
      ...(s.unusable ? { why: s.unusable } : {}),
    });
  }
  const cur = [...currents.values()].sort((a, b) => a.miles - b.miles).slice(0, count);
  for (const c of cur) {
    for (const l of [c.bins, c.badBins]) l.sort((a, b) => (a.depth_ft == null) - (b.depth_ft == null) || (a.depth_ft ?? 0) - (b.depth_ft ?? 0));
    if (!c.bins.length) c.unsupported = c.badBins[0].why;
    if (c.kind === "none") c.unsupported = "NOAA lists no constants or reference station for it";
  }
  return { site: { lat, lon }, tide: tides.slice(0, count), current: cur };
}

// ---- building ---------------------------------------------------------------

/** Python's round(): halves go to the even neighbour. */
export function pyRound(x) {
  const f = Math.floor(x), d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

const angle16 = (deg) => ((pyRound(deg / 360.0 * 65536) % 65536) + 65536) % 65536;

async function tideParts(noaa, sid) {
  const meta = (await noaa.tideListing()).find((s) => s.id === sid);
  if (!meta) throw new PackError(`${sid} is not a NOAA tide-prediction station`);
  let ref = sid, off = null;
  if (meta.type === "S") {
    off = await noaa.offsets(sid);
    if (off.heightAdjustedType !== "R") {
      throw new PackError(`${sid} uses additive height offsets, which are not supported`);
    }
    ref = off.refStationId;
  }
  const hc = await noaa.harcon(ref);
  const rows = [...(hc.HarmonicConstituents || [])].sort((a, b) => a.number - b.number);
  if (!rows.length) throw new PackError(`reference station ${ref} has no harmonic constituents`);
  const datums = await noaa.datums(ref);
  const v = {};
  for (const d of datums.datums || []) v[d.name] = d.value;
  if (!("MSL" in v) || !("MLLW" in v)) throw new PackError(`station ${ref} publishes no MSL/MLLW datums`);
  return { meta, ref, off, rows, z0: v.MSL - v.MLLW };
}

async function currentParts(noaa, cid, bin) {
  const hc = await noaa.currentHarcon(cid, bin);
  const rows = hc.HarmonicConstituents || [];
  if (!rows.length) throw new PackError(`${cid} bin ${bin}: no harmonic constituents (subordinate current station?)`);
  const meta = (await noaa.currentListing()).find((s) => s.id === cid && parseInt(s.currbin, 10) === bin);
  if (!meta) throw new PackError(`${cid} has no bin ${bin}`);
  const p = await noaa.currentDirections(cid, bin);
  const cp = p?.current_predictions?.cp?.[0];
  if (!cp) throw new PackError(`${cid} bin ${bin}: NOAA gave no flood and ebb directions`);
  const deg = (x) => ((Math.trunc(Number(x)) % 360) + 360) % 360;
  return { meta, rows, flood: deg(cp.meanFloodDir), ebb: deg(cp.meanEbbDir) };
}

/** A NUL-padded ASCII field (other characters become "?"). */
function cstr(s, size) {
  const out = new Uint8Array(size);
  let i = 0;
  for (const ch of s) {
    if (i >= size - 1) break;
    const c = ch.codePointAt(0);
    out[i++] = c < 128 ? c : 63;
  }
  return out;
}

/** A little-endian byte writer, like struct.pack. */
class Bytes {
  constructor() { this.parts = []; this.length = 0; }
  push(n, fn) {
    const b = new Uint8Array(n);
    fn(new DataView(b.buffer));
    this.parts.push(b);
    this.length += n;
    return this;
  }
  u8(v) { return this.push(1, (d) => d.setUint8(0, v)); }
  u16(v) { return this.push(2, (d) => d.setUint16(0, v, true)); }
  i16(v) { return this.push(2, (d) => d.setInt16(0, v, true)); }
  u32(v) { return this.push(4, (d) => d.setUint32(0, v, true)); }
  f32(v) { return this.push(4, (d) => d.setFloat32(0, v, true)); }
  raw(b) { this.parts.push(b); this.length += b.length; return this; }
  zeros(n) { return this.raw(new Uint8Array(n)); }
  bytes() {
    const out = new Uint8Array(this.length);
    let o = 0;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** zlib.crc32 */
export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/**
 * Builds a pack: {blob: Uint8Array, info}. Options: tide (NOAA id), current
 * and bin (optional), first and last year, siteOffsetMin, siteFactor,
 * created (Unix seconds; now by default).
 */
export async function build(noaa, {
  tide, current = null, bin = null, first = 2026, last = 2099,
  siteOffsetMin = 0, siteFactor = 1.0, created = Math.floor(Date.now() / 1000),
  progress = () => {},
}) {
  if (!(first >= 2000 && first <= last && last <= 2104)) throw new PackError("years must lie within 2000..2104");
  progress("Reading the tide station's constants");
  const { meta, ref, off, rows, z0 } = await tideParts(noaa, tide);
  const names = rows.map((r) => r.name);
  const n = names.length;
  const tfirst = first - 1, tyears = last - first + 3;          // one margin year each side
  const tables = [];
  for (let y = tfirst; y < tfirst + tyears; y++) tables.push(yearTable(y));
  const missing = names.filter((c) => !(c in tables[0]));
  if (missing.length) throw new PackError(`no astronomical arguments for ${missing.join(", ")}`);

  const sections = [];
  const add = (b) => {
    const bytes = b.bytes();
    const padded = new Uint8Array(bytes.length + ((4 - (bytes.length % 4)) % 4));
    padded.set(bytes);
    sections.push(padded);
  };

  let b = new Bytes();
  for (const r of rows) b.u32(pyRound(r.speed / 360 / 3600 * 2 ** 32 * 256));
  add(b);
  b = new Bytes();
  for (const t of tables) for (const c of names) b.u16(angle16(t[c][1]));
  add(b);
  b = new Bytes();
  for (const t of tables) for (const c of names) b.u16(pyRound(t[c][0] * 16384));
  add(b);
  b = new Bytes().f32(z0);
  for (const r of rows) b.f32(r.amplitude);
  for (const r of rows) b.u16(angle16(r.phase_GMT));
  add(b);
  let th = 0, tl = 0, rh = 1.0, rl = 1.0;
  if (off) {
    th = off.timeOffsetHighTide; tl = off.timeOffsetLowTide;
    rh = off.heightOffsetHighTide; rl = off.heightOffsetLowTide;
  }
  add(new Bytes().raw(cstr(meta.name, NAME)).raw(cstr(tide, 12)).i16(th).i16(tl).f32(rh).f32(rl));
  let flags = off ? 2 : 0;
  let cur = null;
  if (current) {
    progress("Reading the current station's constants");
    const listed = (await noaa.currentListing()).find((s) => s.id === current && parseInt(s.currbin, 10) === bin);
    if (!listed) throw new PackError(`${current} has no bin ${bin}`);
    // a subordinate station: its reference's constants, with NOAA's corrections
    // NOAA lists a few stations as subordinate yet predicts them from their own constants: use those
    let sub = null;
    if (listed.type === "S" && !((await noaa.currentHarcon(current, bin)).HarmonicConstituents || []).length) {
      // NOAA publishes corrections for each bin, but its predictions for every bin use the lowest bin's
      // (checked against eight two-bin stations in 2026-12): use those, so the clock agrees with NOAA
      const bins = (await noaa.currentListing()).filter((s) => s.id === current && s.type === "S")
        .map((s) => parseInt(s.currbin, 10));
      const o = await noaa.currentOffsets(current, Math.min(...bins));
      const need = ["sbfTimeAdjMin", "mfcTimeAdjMin", "sbeTimeAdjMin", "mecTimeAdjMin", "mfcAmpAdj", "mecAmpAdj"];
      if (!o?.refStationId || o.refStationBin == null || need.some((k) => typeof o[k] !== "number")) {
        throw new PackError(`${current} bin ${bin}: NOAA gives no complete corrections to a reference station`);
      }
      if (!(o.mfcAmpAdj > 0 && o.mecAmpAdj > 0)) throw new PackError(`${current} bin ${bin}: a speed ratio of zero`);
      // the flood and ebb directions are the chosen bin's own, as NOAA reports them for it
      const own = await noaa.currentOffsets(current, bin);
      sub = { ...o, meanFloodDir: own?.meanFloodDir ?? o.meanFloodDir, meanEbbDir: own?.meanEbbDir ?? o.meanEbbDir };
    }
    const c = await currentParts(noaa, sub ? sub.refStationId : current, sub ? sub.refStationBin : bin);
    const by = new Map(c.rows.map((r) => [r.constituentName, r]));
    const extra = [...by.keys()].filter((k) => !names.includes(k)).sort();
    if (extra.length) throw new PackError(`current constituents not in the tide set: ${extra.join(", ")}`);
    const mean = c.rows[0].majorMeanSpeed;
    b = new Bytes().f32(mean);
    for (const name of names) b.f32(by.has(name) ? by.get(name).majorAmplitude : 0.0);
    for (const name of names) b.u16(by.has(name) ? angle16(by.get(name).majorPhaseGMT) : 0);
    add(b);
    const depth = listed.depth != null ? parseFloat(listed.depth) : 0.0;
    const deg = (x) => ((Math.trunc(Number(x)) % 360) + 360) % 360;
    const flood = sub ? deg(sub.meanFloodDir) : c.flood, ebb = sub ? deg(sub.meanEbbDir) : c.ebb;
    b = new Bytes().raw(cstr(listed.name, NAME)).raw(cstr(current, 12)).u16(flood).u16(ebb).u8(bin).zeros(3).f32(depth);
    if (sub) {
      b.i16(sub.sbfTimeAdjMin).i16(sub.mfcTimeAdjMin).i16(sub.sbeTimeAdjMin).i16(sub.mecTimeAdjMin)
        .f32(sub.mfcAmpAdj).f32(sub.mecAmpAdj).raw(cstr(sub.refStationId, 12)).u8(sub.refStationBin).zeros(3);
      flags |= 4;
    }
    add(b);
    flags |= 1;
    cur = { id: current, name: listed.name, bin, depth_ft: depth, flood_dir: flood, ebb_dir: ebb, mean_kn: mean,
            kind: sub ? "subordinate" : "harmonic" };
    if (sub) {
      cur.reference = { id: sub.refStationId, bin: sub.refStationBin, name: c.meta.name };
      cur.offsets = { sbf_min: sub.sbfTimeAdjMin, mf_min: sub.mfcTimeAdjMin, sbe_min: sub.sbeTimeAdjMin,
                      me_min: sub.mecTimeAdjMin, flood_ratio: sub.mfcAmpAdj, ebb_ratio: sub.mecAmpAdj };
    }
  }

  const offsets = [];
  let pos = 64;
  for (const s of sections) { offsets.push(pos); pos += s.length; }
  while (offsets.length < 7) offsets.push(0);
  const body = new Bytes().u32(created).u16(tfirst).u16(tyears).u8(n).u8(flags)
    .i16(siteOffsetMin).f32(siteFactor);
  for (const o of offsets) body.u32(o);
  body.zeros(8);
  const rest = new Bytes().raw(body.bytes());
  for (const s of sections) rest.raw(s);
  const restBytes = rest.bytes();
  const total = 12 + restBytes.length;
  const blob = new Bytes().raw(new TextEncoder().encode(flags & 4 ? "TPK3" : "TPK2")).u32(total).u32(crc32(restBytes))
    .raw(restBytes).bytes();
  if (blob.length > MAX_PACK) throw new PackError(`The file is ${blob.length} bytes; a slot holds ${MAX_PACK}. Choose fewer years.`);
  const info = {
    bytes: blob.length, years: [first, last], constituents: n,
    tide: {
      id: tide, name: meta.name, kind: off ? "subordinate" : "harmonic",
      reference: off ? ref : null, msl_above_mllw_ft: Math.round(z0 * 1000) / 1000,
      offsets: off ? { high_min: th, low_min: tl, high_ratio: rh, low_ratio: rl } : null,
    },
    current: cur,
    site: { offset_min: siteOffsetMin, height_factor: siteFactor },
  };
  return { blob, info };
}

const cread = (b, o, size) => {
  let s = "";
  for (let i = 0; i < size && b[o + i]; i++) s += String.fromCharCode(b[o + i]);
  return s;
};

/** What a pack holds (tidepack.py info). Throws PackError if it isn't one. */
export function info(blob) {
  const magic = String.fromCharCode(...blob.slice(0, 4));
  if (magic !== "TPK2" && magic !== "TPK3") {
    throw new PackError("Not a station file" + (magic === "TPK1" ? " (old TPK1 format: rebuild it)" : ""));
  }
  const d = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const total = d.getUint32(4, true), crc = d.getUint32(8, true);
  const created = d.getUint32(12, true), first = d.getUint16(16, true), years = d.getUint16(18, true);
  const n = d.getUint8(20), flags = d.getUint8(21), soff = d.getInt16(22, true), sfac = d.getFloat32(24, true);
  const offs = [];
  for (let i = 0; i < 7; i++) offs.push(d.getUint32(28 + 4 * i, true));
  const out = {
    bytes: total, crc_ok: total <= blob.length && crc32(blob.subarray(12, total)) === crc,
    created: new Date(created * 1000).toISOString(),
    years: [first + 1, first + years - 2], constituents: n,
    tide: { name: cread(blob, offs[4], NAME), id: cread(blob, offs[4] + NAME, 12),
            kind: flags & 2 ? "subordinate" : "harmonic" },
    current: null,
    site: { offset_min: soff, height_factor: Math.round(sfac * 10000) / 10000 },
  };
  if (flags & 1) {
    const o = offs[6];
    out.current = {
      name: cread(blob, o, NAME), id: cread(blob, o + NAME, 12),
      bin: d.getUint8(o + NAME + 16), flood_dir: d.getUint16(o + NAME + 12, true), ebb_dir: d.getUint16(o + NAME + 14, true),
      kind: flags & 4 ? "subordinate" : "harmonic",
    };
    if (flags & 4) {
      out.current.offsets = {
        sbf_min: d.getInt16(o + NAME + 24, true), mf_min: d.getInt16(o + NAME + 26, true),
        sbe_min: d.getInt16(o + NAME + 28, true), me_min: d.getInt16(o + NAME + 30, true),
        flood_ratio: Math.round(d.getFloat32(o + NAME + 32, true) * 1000) / 1000,
        ebb_ratio: Math.round(d.getFloat32(o + NAME + 36, true) * 1000) / 1000,
      };
      out.current.reference = { id: cread(blob, o + NAME + 40, 12), bin: d.getUint8(o + NAME + 52) };
    }
  }
  return out;
}

export { NoaaError, RECORD };
