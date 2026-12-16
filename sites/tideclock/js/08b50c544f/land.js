// Land for the station map, from OpenStreetMap's land polygons cut into small
// files on this site (tools/maptiles.py makes them; nothing loads from other
// sites). Three levels of detail (0-2); the map picks one by how far it reaches.
// Map data (c) OpenStreetMap contributors, under the Open Database License.

const BASE = "/map/";
const LEVELS = [[2, 25], [1, 120], [0, Infinity]];   // [level, up to this many miles from the middle]
const MILES_PER_DEG = 69.17;
const indexes = new Map();
const files = new Map();

const getJSON = (url) => fetch(url).then((r) => {
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
});

/** The level of detail for a map reaching this many miles from its middle. */
export function levelFor(miles) {
  return LEVELS.find(([, reach]) => miles <= reach)[0];
}

function index(level) {
  if (!indexes.has(level)) {
    indexes.set(level, getJSON(`${BASE}${level}/index.json`).then((x) => ({
      cell: x.cell, q: x.q, land: new Set(x.land), data: new Set(x.data),
    })).catch((err) => { indexes.delete(level); throw err; }));
  }
  return indexes.get(level);
}

function cellFile(level, key) {
  const url = `${BASE}${level}/${key}.json`;
  if (!files.has(url)) files.set(url, getJSON(url).catch((err) => { files.delete(url); throw err; }));
  return files.get(url);
}

/**
 * An SVG path of the land within `miles` of (lat, lon), in the map's own
 * coordinates: project(lat, lon) -> [x, y]. Empty if the map files are missing.
 * `level` forces a level of detail (otherwise it follows `miles`).
 */
export async function landPath({ lat, lon, miles, project, level = levelFor(miles) }) {
  const ix = await index(level);
  const size = ix.cell, q = ix.q;
  const dlat = miles / MILES_PER_DEG;
  const dlon = miles / (MILES_PER_DEG * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  const i0 = Math.floor((lat - dlat) / size), i1 = Math.floor((lat + dlat) / size);
  const j0 = Math.floor((lon - dlon) / size), j1 = Math.floor((lon + dlon) / size);
  const pt = (la, lo) => project(la, lo).map((v) => Math.round(v * 10) / 10).join(" ");
  const parts = [], waits = [];
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const key = `${i}_${j}`, lat0 = i * size, lon0 = j * size;
      if (ix.land.has(key)) {
        // all land: the cell's square, counter-clockwise like the land's outlines
        parts.push(`M${pt(lat0, lon0)}L${pt(lat0, lon0 + size)}L${pt(lat0 + size, lon0 + size)}L${pt(lat0 + size, lon0)}Z`);
      } else if (ix.data.has(key)) {
        waits.push(cellFile(level, key).then(({ r }) => {
          for (const ring of r) {
            let x = ring[0], y = ring[1];
            let d = `M${pt(lat0 + (y / q) * size, lon0 + (x / q) * size)}`;
            for (let k = 2; k < ring.length; k += 2) {
              x += ring[k];
              y += ring[k + 1];
              d += `L${pt(lat0 + (y / q) * size, lon0 + (x / q) * size)}`;
            }
            parts.push(`${d}Z`);
          }
        }));
      }
    }
  }
  await Promise.all(waits);
  return parts.join("");
}
