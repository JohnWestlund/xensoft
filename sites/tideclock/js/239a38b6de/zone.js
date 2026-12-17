// The clock's time zones (core/tz.c), and which one to offer when a station is
// chosen. The zone comes from this computer, because it is for where the clock
// hangs; the station's own standard offset (NOAA's timezonecorr) is only checked
// against it.

/** The clock's zones in its menu's order, each with a place that keeps the same rules. */
export const CLOCK_ZONES = [
  { id: "PT", name: "Pacific", iana: "America/Los_Angeles", std: -8 },
  { id: "MT", name: "Mountain", iana: "America/Denver", std: -7 },
  { id: "AZ", name: "Arizona", iana: "America/Phoenix", std: -7 },
  { id: "CT", name: "Central", iana: "America/Chicago", std: -6 },
  { id: "ET", name: "Eastern", iana: "America/New_York", std: -5 },
  { id: "AKT", name: "Alaska", iana: "America/Anchorage", std: -9 },
  { id: "HT", name: "Hawaii", iana: "Pacific/Honolulu", std: -10 },
  { id: "UTC", name: "UTC", iana: "UTC", std: 0 },
];

const formats = new Map();
/** Minutes east of UTC in zone iana at date. */
export function offsetMin(iana, date) {
  if (!formats.has(iana)) formats.set(iana, new Intl.DateTimeFormat("en-US", { timeZone: iana, timeZoneName: "longOffset" }));
  const name = formats.get(iana).formatToParts(date).find((p) => p.type === "timeZoneName")?.value || "GMT";
  const m = /GMT([+\-−])(\d{1,2})(?::(\d\d))?/.exec(name);
  if (!m) return 0;
  return (m[1] === "+" ? 1 : -1) * (+m[2] * 60 + +(m[3] || 0));
}

/**
 * The clock zone that keeps the same time as iana all through year (noon UTC
 * each day), or null: a zone with other daylight-saving dates, or an offset the
 * clock doesn't have, matches none.
 */
export function clockZoneFor(iana, year = new Date().getUTCFullYear()) {
  if (!iana) return null;
  const exact = CLOCK_ZONES.find((z) => z.iana === iana);
  if (exact) return exact;
  let zone;
  try { zone = offsetMin(iana, new Date(Date.UTC(year, 0, 15))); } catch { return null; }   // not a zone this browser knows
  const at = (y, d) => new Date(Date.UTC(y, 0, 1 + d, 12));
  for (const z of CLOCK_ZONES) {
    if (offsetMin(z.iana, at(year, 14)) !== zone || offsetMin(z.iana, at(year, 195)) !== offsetMin(iana, at(year, 195))) continue;
    let same = true;
    for (let d = 0; d < 366 && same; d++) same = offsetMin(z.iana, at(year, d)) === offsetMin(iana, at(year, d));
    if (same) return z;
  }
  return null;
}

/** "UTC−4", "UTC+10", "UTC−9:30" */
export function utcText(hours) {
  if (!hours) return "UTC";
  const h = Math.trunc(Math.abs(hours)), m = Math.round((Math.abs(hours) - h) * 60);
  return `UTC${hours < 0 ? "−" : "+"}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

/**
 * What to offer for the time zone when a station is chosen.
 *   computer: this computer's zone (Intl.DateTimeFormat().resolvedOptions().timeZone)
 *   station: { name, std } with std NOAA's timezonecorr (standard hours from UTC), or null if unknown
 * Returns { zone: a CLOCK_ZONES entry or null, tick, note }: tick only when the computer's
 * zone is one the clock has and agrees with the station's standard time.
 */
export function offerZone(computer, station) {
  const zone = clockZoneFor(computer);
  const std = station && Number.isFinite(station.std) ? station.std : null;
  const onClock = std === null ? null : CLOCK_ZONES.filter((z) => z.std === std);
  const name = station?.name || "The station";
  if (!zone) {
    const hint = onClock?.length ? ` ${name} keeps ${onClock.map((z) => z.name).join(" or ")} time.` : "";
    return { zone: null, tick: false,
      note: `This computer's time zone (${computer || "unknown"}) isn't one the clock has: it has the US zones and UTC. Choose one under Display settings → Time zone.${hint}` };
  }
  if (std === null || std === zone.std) return { zone, tick: true, note: "" };
  if (!onClock.length) {
    return { zone, tick: false,
      note: `${name} keeps ${utcText(std)}, a time zone the clock doesn't have (it has the US zones and UTC). Tick this to use this computer's zone anyway.` };
  }
  return { zone, tick: false,
    note: `This computer is on ${zone.name} time, but ${name} keeps ${onClock.map((z) => z.name).join(" or ")} time (${utcText(std)}). Tick this if the clock will hang where this computer is; otherwise choose its zone under Display settings → Time zone.` };
}
