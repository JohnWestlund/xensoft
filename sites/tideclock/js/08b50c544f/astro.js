// Schureman node factors (f) and equilibrium arguments (V0+u) for the 37 NOAA
// constituents: a line-for-line port of tools/astro.py, so a pack built here
// matches one built by tidepack.py byte for byte (web/test/pack.test.mjs).
// NOAA convention: V0 at 00:00 UTC on 1 January, u and f at the middle of the year.

const OBLIQUITY = 23.452294;   // deg
const INCLINATION = 5.145376;  // deg, lunar orbit
const R = Math.PI / 180;   // as CPython's math.radians and math.degrees
const D = 180 / Math.PI;

const sin = (d) => Math.sin(d * R);
const cos = (d) => Math.cos(d * R);
const tan = (d) => Math.tan(d * R);
const atan = (x) => Math.atan(x) * D;
const atan2 = (y, x) => Math.atan2(y, x) * D;
// Python's % takes the sign of the divisor
const mod = (a, n) => ((a % n) + n) % n;
const wrap = (d) => mod(d + 180.0, 360.0) - 180.0;

const J2000 = Date.UTC(2000, 0, 1, 12) / 1000;

export function meanLongitudes(epochSeconds) {
  const T = (epochSeconds - J2000) / 86400.0 / 36525.0;
  const s = 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T;
  const h = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  const p = 83.3532465 + 4069.0137287 * T - 0.0103200 * T * T;
  const N = 125.0445479 - 1934.1362891 * T + 0.0020754 * T * T;
  const p1 = 282.93735 + 1.71946 * T + 0.00046 * T * T;
  return [s, h, p, N, p1].map((x) => mod(x, 360.0));
}

function lunarAngles(N, p) {
  const w = OBLIQUITY, i = INCLINATION;
  const I = Math.acos(cos(i) * cos(w) - sin(i) * sin(w) * cos(N)) * D;
  const half = wrap(N) / 2.0;
  const a = atan(cos((w - i) / 2) / cos((w + i) / 2) * tan(half));
  const b = atan(sin((w - i) / 2) / sin((w + i) / 2) * tan(half));
  const xi = wrap(-(a - half + b - half));
  const nu = wrap(a - b);
  const nu1 = atan2(sin(2 * I) * sin(nu), sin(2 * I) * cos(nu) + 0.3347);            // 224
  const nu2 = 0.5 * atan2(sin(I) ** 2 * sin(2 * nu), sin(I) ** 2 * cos(2 * nu) + 0.0727); // 232
  const P = mod(p - xi, 360.0);
  return [I, xi, nu, nu1, nu2, P];
}

/** {name: [f, V0+u in degrees]} for one calendar year. */
export function yearTable(year) {
  const start = Date.UTC(year, 0, 1) / 1000;
  const end = Date.UTC(year + 1, 0, 1) / 1000;
  const [s, h, p, , p1] = meanLongitudes(start);
  const [, , pm, Nm] = meanLongitudes(start + (end - start) / 2);
  const [I, xi, nu, nu1, nu2, P] = lunarAngles(Nm, pm);
  const T = 180.0; // hour angle of the mean sun at 00:00 UTC
  const hi = I / 2.0;

  const f_mm = (2.0 / 3.0 - sin(I) ** 2) / 0.5021;                               // 73
  const f_mf = sin(I) ** 2 / 0.1578;                                              // 74
  const f_o1 = sin(I) * cos(hi) ** 2 / 0.3800;                                    // 75
  const f_j1 = sin(2 * I) / 0.7214;                                               // 76
  const f_oo1 = sin(I) * sin(hi) ** 2 / 0.0164;                                   // 77
  const f_m2 = cos(hi) ** 4 / 0.9154;                                             // 78
  const f_m3 = cos(hi) ** 6 / 0.8758;                                             // 149
  const f_k1 = Math.sqrt(0.8965 * sin(2 * I) ** 2 + 0.6001 * sin(2 * I) * cos(nu) + 0.1006); // 227
  const f_k2 = Math.sqrt(19.0444 * sin(I) ** 4 + 2.7702 * sin(I) ** 2 * cos(2 * nu) + 0.0981); // 235
  const t2 = tan(hi) ** 2;
  const f_l2 = f_m2 * Math.sqrt(1 - 12 * t2 * cos(2 * P) + 36 * t2 * t2);         // 215
  const Rr = atan2(sin(2 * P), 1.0 / (6 * t2) - cos(2 * P));                      // 214
  const qa_inv = Math.sqrt(2.310 + 1.435 * cos(2 * P));                           // 197
  const Q = atan2((5 * cos(I) - 1) * sin(P), (7 * cos(I) + 1) * cos(P));          // 203

  const m2 = [f_m2, 2 * T - 2 * s + 2 * h, 2 * xi - 2 * nu];
  const k1 = [f_k1, T + h - 90, -nu1];
  const s2 = [1.0, 2 * T, 0.0];
  const n2 = [f_m2, 2 * T - 3 * s + 2 * h + p, 2 * xi - 2 * nu];

  const compound = (...parts) => {
    let f = 1.0, v = 0.0, u = 0.0;
    for (const [[cf, cv, cu], n] of parts) {
      f *= cf ** Math.abs(n);
      v += n * cv;
      u += n * cu;
    }
    return [f, v, u];
  };

  const t = {
    M2: m2, S2: s2, N2: n2, K1: k1,
    M4: compound([m2, 2]),
    O1: [f_o1, T - 2 * s + h + 90, 2 * xi - nu],
    M6: compound([m2, 3]),
    MK3: compound([m2, 1], [k1, 1]),
    S4: compound([s2, 2]),
    MN4: compound([m2, 1], [n2, 1]),
    NU2: [f_m2, 2 * T - 3 * s + 4 * h - p, 2 * xi - 2 * nu],
    S6: compound([s2, 3]),
    MU2: [f_m2, 2 * T - 4 * s + 4 * h, 2 * xi - 2 * nu],
    "2N2": [f_m2, 2 * T - 4 * s + 2 * h + 2 * p, 2 * xi - 2 * nu],
    OO1: [f_oo1, T + 2 * s + h - 90, -2 * xi - nu],
    LAM2: [f_m2, 2 * T - s + p + 180, 2 * xi - 2 * nu],
    S1: [1.0, T, 0.0],
    M1: [f_o1 * qa_inv, T - s + h - 90, xi - nu + Q],
    J1: [f_j1, T + s + h - p - 90, -nu],
    MM: [f_mm, s - p, 0.0],
    SSA: [1.0, 2 * h, 0.0],
    SA: [1.0, h, 0.0],
    MSF: [f_m2, 2 * s - 2 * h, 0.0],
    MF: [f_mf, 2 * s, -2 * xi],
    RHO: [f_o1, T - 3 * s + 3 * h - p + 90, 2 * xi - nu],
    Q1: [f_o1, T - 3 * s + h + p + 90, 2 * xi - nu],
    T2: [1.0, 2 * T - h + p1, 0.0],
    R2: [1.0, 2 * T + h - p1 + 180, 0.0],
    "2Q1": [f_o1, T - 4 * s + h + 2 * p + 90, 2 * xi - nu],
    P1: [1.0, T - h + 90, 0.0],
    "2SM2": [f_m2, 2 * T + 2 * s - 2 * h, -2 * xi + 2 * nu],
    M3: [f_m3, 3 * T - 3 * s + 3 * h, 3 * xi - 3 * nu],
    L2: [f_l2, 2 * T - s + 2 * h - p + 180, 2 * xi - 2 * nu - Rr],
    "2MK3": compound([m2, 2], [k1, -1]),
    K2: [f_k2, 2 * T + 2 * h, -2 * nu2],
    M8: compound([m2, 4]),
    MS4: compound([m2, 1], [s2, 1]),
  };
  const out = {};
  for (const [name, [f, v, u]] of Object.entries(t)) out[name] = [f, mod(v + u, 360.0)];
  return out;
}
