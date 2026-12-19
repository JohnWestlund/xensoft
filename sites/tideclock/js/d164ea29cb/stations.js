// The stations, from this site: NOAA's lists, constants and corrections, made
// into small files by tools/stationdata.mjs, which also built every station's
// file and checked it against NOAA's predictions. They answer the same questions
// as Noaa (noaa.js), in NOAA's own words, so pack.js builds the same bytes from
// either. NOAA itself is asked only for what isn't here: when these files are
// missing or damaged, or for a station they don't have.
//
//   <base>index.json   every station: name, place, kind, depths, what can't be used and why
//   <base>t<n>.json    tide stations n*per .. in the index's order: constants or corrections, and the check
//   <base>c<n>.json    current stations, the same, by depth bin
import { Noaa } from "./noaa.js";
import { build, crc32, info as packInfo } from "./pack.js";

export const FORMAT = 1;
export const NO_PREDICTIONS = "NOAA lists no constants or reference station for it";

/** Thrown for what these files don't hold. */
export class NotHere extends Error {}

const KIND = { tide: "t", current: "c" };

/** A station file's name: "t03.json". */
export const shardName = (kind, n) => `${KIND[kind]}${String(n).padStart(2, "0")}.json`;

/** Fetches a file's bytes from this site. */
async function siteBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

const parse = (bytes) => JSON.parse(new TextDecoder().decode(bytes));

/** The check's numbers as validate.js gives them, from their short form. */
const TIDE_CHECK = ["events", "missing", "extra", "time_rms_min", "time_max_min", "height_rms_ft", "height_max_ft"];
const CURRENT_CHECK = ["slacks", "slack_missing", "slack_extra", "slack_rms_min", "slack_max_min",
  "maxima", "max_missing", "max_time_rms_min", "max_time_max_min", "max_speed_rms_kn", "max_speed_max_kn", "samples", "rms_kn", "max_kn"];
const fieldsOf = (kind) => (kind === "tide" ? TIDE_CHECK : CURRENT_CHECK);

/** [run, passed, ...numbers]: run is a row of the file's `runs`. */
export function packCheck(kind, r, run) {
  const s = r[kind];
  return [run, r.passed ? 1 : 0, ...fieldsOf(kind).map((f) => s[f]), ...(r.skipped.length ? [r.skipped] : [])];
}
function readCheck(kind, k, runs) {
  const f = fieldsOf(kind), [date, months] = runs[k[0]];
  return { date, months, passed: !!k[1], skipped: k[2 + f.length] ?? [],
    numbers: { ...Object.fromEntries(f.map((n, i) => [n, k[2 + i]])), six_minute: false } };      // (compared at NOAA's events)
}

/** Constants as whole numbers (thousandths, and tenths of a degree): [1827, …] is 1.827. Any that aren't stay as they are. */
export function packNumbers(list, scale) {
  const out = list.map((x) => Math.round(x * scale));
  return out.every((n, i) => n / scale === list[i]) ? out : { raw: list };
}
const numbers = (x, scale) => (Array.isArray(x) ? x.map((n) => n / scale) : x.raw);

/** This site's files alone: anything they don't hold throws NotHere. */
export class HostedData extends Noaa {
  constructor(base, bytes = siteBytes) {
    super(() => { throw new NotHere("not in this site's station data"); });
    this.base = base;
    this.bytes = bytes;
    this.files = new Map();
    this.ready = null;
  }

  /** The index: {made, tides: NOAA's rows, currents: NOAA's rows, at: where each station's constants are}. */
  index() {
    return this.ready ??= this.bytes(`${this.base}index.json`).then((b) => this.read(parse(b)))
      .catch((err) => { this.ready = null; throw err; });
  }

  read(x) {
    if (x.format !== FORMAT) throw new Error(`station data in format ${x.format}`);
    const t = x.tide, c = x.current;
    for (const [list, cols] of [[t, ["name", "state", "lat", "lng", "ref", "std"]], [c, ["name", "lat", "lng", "type", "ref", "bins"]]]) {
      if (!cols.every((k) => list[k].length === list.id.length)) throw new Error("the station index is damaged");
    }
    const tides = t.id.map((id, i) => ({
      id, name: t.name[i], state: x.states[t.state[i]], lat: t.lat[i], lng: t.lng[i], timezonecorr: t.std[i],
      type: t.ref[i] === "" ? "R" : "S", reference_id: typeof t.ref[i] === "number" ? t.id[t.ref[i]] : t.ref[i],
      ...(t.bad[i] != null ? { unusable: x.reasons[t.bad[i]] } : {}),
    }));
    const currents = [];
    c.id.forEach((id, i) => {
      for (const [bin, depth, type, bad] of c.bins[i]) {
        currents.push({ id, name: c.name[i], lat: c.lat[i], lng: c.lng[i], currbin: bin, depth, type: type || c.type[i],
          ...(c.ref[i] ? { reference: c.ref[i] } : {}), ...(bad != null ? { unusable: x.reasons[bad] } : {}) });
      }
    });
    this.x = x;
    return { made: x.made, tides, currents,
      at: { tide: new Map(t.id.map((id, i) => [id, i])), current: new Map(c.id.map((id, i) => [id, i])) } };
  }

  /** Which file a station is in, and where in it; null if it isn't here. */
  async where(kind, id) {
    const i = (await this.index()).at[kind].get(id);
    if (i === undefined) return null;
    const per = this.x[kind].per;
    return { file: Math.floor(i / per), at: i % per };
  }

  /** One station's entry, and the checking runs its file names. */
  async entry(kind, id) {
    const w = await this.where(kind, id);
    if (!w) throw new NotHere(`${id} isn't in this site's station data`);
    const name = shardName(kind, w.file);
    if (!this.files.has(name)) {
      const p = this.bytes(`${this.base}${name}`).then((b) => {
        if (crc32(b) !== parseInt(this.x[kind].crc[w.file], 16)) throw new Error(`${name} is damaged`);
        return parse(b);
      });
      p.catch(() => this.files.delete(name));
      this.files.set(name, p);
    }
    const f = await this.files.get(name);
    return { e: f.stations[w.at], runs: f.runs };
  }
  async bin(id, bin) {
    const { e, runs } = await this.entry("current", id);
    if (!e[bin]) throw new NotHere(`${id} bin ${bin} isn't in this site's station data`);
    return { e: e[bin], runs };
  }

  async tideListing() { return (await this.index()).tides; }
  async currentListing() { return (await this.index()).currents; }

  constituents(e) { return e.c ?? Array.from({ length: this.x.usual }, (_, i) => i); }
  async harcon(id) {
    const { e } = await this.entry("tide", id);
    if (!e.a) throw new NotHere(`no constants for ${id}`);
    const a = numbers(e.a, 1000), p = numbers(e.p, 10);
    return { HarmonicConstituents: this.constituents(e).map((n, i) => {
      const [name, number, speed] = this.x.constituents[n];
      return { number, name, speed, amplitude: a[i], phase_GMT: p[i] };
    }) };
  }
  async datums(id) {
    const { e } = await this.entry("tide", id);
    if (!e.z) throw new NotHere(`no datums for ${id}`);
    return { datums: [{ name: "MSL", value: e.z[0] }, { name: "MLLW", value: e.z[1] }] };
  }
  async offsets(id) {
    const { e } = await this.entry("tide", id);
    if (!e.o) throw new NotHere(`no corrections for ${id}`);
    const [refStationId, heightAdjustedType, timeOffsetHighTide, timeOffsetLowTide, heightOffsetHighTide, heightOffsetLowTide] = e.o;
    return { refStationId, heightAdjustedType, timeOffsetHighTide, timeOffsetLowTide, heightOffsetHighTide, heightOffsetLowTide };
  }
  async currentHarcon(id, bin) {
    const { e } = await this.bin(id, bin);
    if (!e.a && e.o) return { HarmonicConstituents: [] };                     // subordinate: it has none, and NOAA says so
    if (!e.a) throw new NotHere(`no constants for ${id} bin ${bin}`);
    const a = numbers(e.a, 1000), p = numbers(e.p, 10);
    return { HarmonicConstituents: this.constituents(e).map((n, i) => ({
      constituentName: this.x.constituents[n][0], majorAmplitude: a[i], majorPhaseGMT: p[i], majorMeanSpeed: e.m })) };
  }
  async currentDirections(id, bin) {
    const { e } = await this.bin(id, bin);
    if (!e.d) throw new NotHere(`no directions for ${id} bin ${bin}`);
    return { current_predictions: { cp: [{ meanFloodDir: e.d[0], meanEbbDir: e.d[1] }] } };
  }
  async currentOffsets(id, bin) {
    const { e } = await this.bin(id, bin);
    if (!e.o) throw new NotHere(`no corrections for ${id} bin ${bin}`);
    const [refStationId, refStationBin, sbfTimeAdjMin, mfcTimeAdjMin, sbeTimeAdjMin, mecTimeAdjMin, mfcAmpAdj, mecAmpAdj, meanFloodDir, meanEbbDir] = e.o;
    return { refStationId, refStationBin, sbfTimeAdjMin, mfcTimeAdjMin, sbeTimeAdjMin, mecTimeAdjMin, mfcAmpAdj, mecAmpAdj, meanFloodDir, meanEbbDir };
  }

  /** The check made when these files were: what it compared and found for one station, or null if there's none. */
  async check(kind, id, bin) {
    const { e, runs } = kind === "tide" ? await this.entry("tide", id) : await this.bin(id, bin);
    return e.k ? readCheck(kind, e.k, runs) : null;
  }
}

/** What the setup page asks for stations: this site's files, and NOAA for what they can't answer. */
export class Stations extends Noaa {
  /** base: the folder with the files ("/stations/<version>/"), or "" for NOAA alone. */
  constructor(base, { get, bytes } = {}) {
    super(get);
    this.hosted = base ? new HostedData(base, bytes) : null;
    this.failedAt = -Infinity;
    this.extra = { tide: [], current: [] };
  }

  /** The index, or null when it can't be had (asked again after a while). Never asks NOAA. */
  async index() {
    if (!this.hosted || Date.now() - this.failedAt < 30000) return null;
    try { return await this.hosted.index(); } catch { this.failedAt = Date.now(); return null; }
  }

  /** This site's answer if it has one, else NOAA's. */
  async ask(method, ...args) {
    if (await this.index()) {
      try { return await this.hosted[method](...args); } catch { /* not here, or its file is missing or damaged */ }
    }
    return super[method](...args);
  }
  offsets(...a) { return this.ask("offsets", ...a); }
  harcon(...a) { return this.ask("harcon", ...a); }
  datums(...a) { return this.ask("datums", ...a); }
  currentHarcon(...a) { return this.ask("currentHarcon", ...a); }
  currentDirections(...a) { return this.ask("currentDirections", ...a); }
  currentOffsets(...a) { return this.ask("currentOffsets", ...a); }
  async tideListing() { const ix = await this.index(); return ix ? [...ix.tides, ...this.extra.tide] : super.tideListing(); }
  async currentListing() { const ix = await this.index(); return ix ? [...ix.currents, ...this.extra.current] : super.currentListing(); }

  /**
   * Makes sure a station named elsewhere (a clock, a link, a file) is in the lists:
   * one that isn't in this site's files is looked for in NOAA's own list.
   */
  async need(tide, current = null) {
    const ix = await this.index();
    if (!ix) return;
    const add = async (kind, id, listing) => {
      if (!id || ix.at[kind].has(id) || this.extra[kind].some((s) => s.id === id)) return;
      this.extra[kind].push(...(await listing()).filter((s) => s.id === id));
    };
    await add("tide", tide, () => super.tideListing());
    await add("current", current, () => super.currentListing());
  }

  /**
   * The check already made for a station file, as validate.js gives it and with the dates (`made`), or
   * null when there's none: only for a file with exactly the bytes these files build, so one made from
   * older constants is never said to be checked.
   */
  async checkOf(blob) {
    if (!(await this.index())) return null;
    const inf = packInfo(blob), c = inf.current;
    const d = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    try {
      const t = await this.hosted.check("tide", inf.tide.id), k = c && await this.hosted.check("current", c.id, c.bin);
      if (!t || (c && !k)) return null;
      const same = (await build(this.hosted, { tide: inf.tide.id, current: c?.id ?? null, bin: c?.bin ?? null,
        first: inf.years[0], last: inf.years[1], siteOffsetMin: inf.site.offset_min, siteFactor: d.getFloat32(24, true),
        created: d.getUint32(12, true) })).blob;
      if (same.length !== blob.length || same.some((b, i) => b !== blob[i])) return null;
      const parts = k ? [t, k] : [t];
      return { pack: inf, passed: parts.every((p) => p.passed), tide: t.numbers, current: k ? k.numbers : null,
        months: [...new Set(parts.flatMap((p) => p.months))].sort(), skipped: [...new Set(parts.flatMap((p) => p.skipped))],
        made: [...new Set(parts.map((p) => p.date))].sort() };
    } catch { return null; }
  }
}
