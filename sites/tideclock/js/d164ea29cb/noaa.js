// NOAA CO-OPS, the source of every station file: the station lists and
// harmonic constants (metadata API) and the predictions a new file is
// checked against (data API). Both answer browsers from any site.
// The same requests as tools/tidepack.py; `get(url, cacheName)` does the
// fetching, so tests can answer from tools/cache/noaa/ (the same file names).

export const MDAPI = "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi";
export const DATAAPI = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter";

export class NoaaError extends Error {}

/** fetch() as JSON; NOAA's error bodies are JSON too, so they come back as data. */
export async function browserGet(url) {
  let res;
  try {
    res = await fetch(url);
  } catch {
    throw new NoaaError("Couldn't reach NOAA. Check the connection and try again.");
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new NoaaError(`NOAA answered HTTP ${res.status} for ${url}`);
  }
}

const pad = (n, w = 2) => String(n).padStart(w, "0");
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
// "2026-06-01 13:06" (UTC) as Unix seconds
export const noaaTime = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10),
  +s.slice(11, 13), +s.slice(14, 16)) / 1000;

export class Noaa {
  constructor(get = browserGet) {
    this.get = get;
    this.memo = new Map();
  }

  once(url, cacheName) {
    if (!this.memo.has(url)) {
      const p = this.get(url, cacheName);
      p.catch(() => this.memo.delete(url));     // a failure can be retried
      this.memo.set(url, p);
    }
    return this.memo.get(url);
  }

  md(path, cacheName) { return this.once(`${MDAPI}/${path}`, cacheName); }

  async tideListing() {
    return (await this.md("stations.json?type=tidepredictions", "tide_stations.json")).stations;
  }

  async currentListing() {
    return (await this.md("stations.json?type=currentpredictions", "current_stations.json")).stations;
  }

  currentOffsets(id, bin) { return this.md(`stations/${id}_${bin}/currentpredictionoffsets.json`, `${id}_${bin}_curoffsets.json`); }
  offsets(id) { return this.md(`stations/${id}/tidepredoffsets.json`, `${id}_offsets.json`); }
  harcon(id) { return this.md(`stations/${id}/harcon.json?units=english`, `${id}_harcon.json`); }
  datums(id) { return this.md(`stations/${id}/datums.json?units=english`, `${id}_datums.json`); }
  currentHarcon(id, bin) {
    return this.md(`stations/${id}/harcon.json?bin=${bin}&units=english`, `${id}_${bin}_harcon.json`);
  }

  /** Mean flood and ebb directions, from one day's slack predictions. */
  currentDirections(id, bin) {
    return this.once(`${DATAAPI}?product=currents_predictions&station=${id}&bin=${bin}`
      + "&begin_date=20260601&end_date=20260601&time_zone=gmt&units=english"
      + "&format=json&interval=MAX_SLACK", `${id}_${bin}_dirs.json`);
  }

  /** [[t, ft, "H"|"L"|undefined]] for a month (interval "hilo" or "6"), or null. */
  async tidePredictions(id, interval, y, m) {
    const d = await this.once(`${DATAAPI}?product=predictions&station=${id}&datum=MLLW&time_zone=gmt`
      + `&units=english&format=json&interval=${interval}`
      + `&begin_date=${y}${pad(m)}01&end_date=${y}${pad(m)}${lastDay(y, m)}`,
      `pred_${id}_${y}${pad(m)}_${interval}.json`);
    if (!d.predictions) return null;
    return d.predictions.map((p) => [noaaTime(p.t), parseFloat(p.v), p.type]);
  }

  /** [[t, knots along the major axis]] every 6 minutes for a month, or null. */
  async currentPredictions(id, bin, y, m) {
    const d = await this.once(`${DATAAPI}?product=currents_predictions&station=${id}&bin=${bin}`
      + `&begin_date=${y}${pad(m)}01&end_date=${y}${pad(m)}${lastDay(y, m)}&time_zone=gmt`
      + "&units=english&format=json&interval=6", `cur_${id}_${bin}_${y}${pad(m)}.json`);
    if (!d.current_predictions) return null;
    return d.current_predictions.cp.map((p) => [noaaTime(p.Time), parseFloat(p.Velocity_Major)]);
  }

  /** Slack water times for a month, or null. */
  async slackTimes(id, bin, y, m) {
    const ev = await this.currentEvents(id, bin, y, m);
    return ev && ev.filter(([, , k]) => k === "slack").map(([t]) => t);
  }

  /** NOAA's slacks and maximum floods and ebbs for a month: [[t, knots, "slack"|"flood"|"ebb"]], or null. */
  async currentEvents(id, bin, y, m) {
    const d = await this.once(`${DATAAPI}?product=currents_predictions&station=${id}&bin=${bin}`
      + `&begin_date=${y}${pad(m)}01&end_date=${y}${pad(m)}${lastDay(y, m)}&time_zone=gmt`
      + "&units=english&format=json&interval=MAX_SLACK", `slack_${id}_${bin}_${y}${pad(m)}.json`);
    if (!d.current_predictions) return null;
    return d.current_predictions.cp.map((p) => [noaaTime(p.Time), parseFloat(p.Velocity_Major), p.Type]);
  }
}
