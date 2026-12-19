// The clock's core (core/*.c), built for the browser by `make web` into
// core.wasm (web/wasm/clock.c says what it exports). Works in Node too, for
// the tests: pass the .wasm bytes.

export async function loadCore(bytes) {
  let onReply = () => {};
  const imports = { env: { reply: (ptr, len) => onReply(text(ptr, len)) } };
  let instance;
  if (bytes) ({ instance } = await WebAssembly.instantiate(bytes, imports));
  else {
    const url = new URL("./core.wasm", import.meta.url);
    try {
      ({ instance } = await WebAssembly.instantiateStreaming(fetch(url), imports));
    } catch {
      // a server that doesn't send application/wasm
      const res = await fetch(url);
      if (!res.ok) throw new Error(`core.wasm: HTTP ${res.status}`);
      ({ instance } = await WebAssembly.instantiate(await res.arrayBuffer(), imports));
    }
  }
  const x = instance.exports;
  const mem = () => new Uint8Array(x.memory.buffer);
  const text = (ptr, len) => {
    const m = mem();
    if (len === undefined) { len = 0; while (m[ptr + len]) len++; }
    return new TextDecoder().decode(m.subarray(ptr, ptr + len));
  };
  const toIo = (bytes) => {
    if (bytes.length > x.io_size()) throw new Error("too big");
    mem().set(bytes, x.io_buf());
  };

  return {
    /** A simulated clock: the firmware's device and USB link, flash in RAM. */
    clock: {
      init() { x.clock_init(); },
      /** Feeds a line to the clock's USB link; the reply comes to onReply. */
      send(line, reply) {
        onReply = reply;
        for (const c of new TextEncoder().encode(line + "\n")) x.clock_feed(c);
      },
      gps(utc, millis) { x.clock_gps(utc >>> 0, millis >>> 0); },
      button(pressed, animMs) { x.clock_button(pressed ? 1 : 0, animMs >>> 0); },
      show(mode, animMs) { x.clock_show(mode, animMs >>> 0); },
      /** One frame: 24 x 8 x RGB bytes, top row first. */
      render(millis, animMs) {
        const p = x.clock_render(millis >>> 0, animMs >>> 0);
        return mem().slice(p, p + 24 * 8 * 3);
      },
      ma() { return x.clock_ma(); },
      mode() { return x.clock_mode(); },
      brightness() { return x.clock_brightness(); },
      menuOpen() { return !!x.clock_menu_open(); },
      /** The tide graph's 24 hours as last drawn: {ft, kn, flags} each, the now column, and whether kn is valid. */
      cols() {
        const cols = [];
        for (let i = 0; i < 24; i++) cols.push({ ft: x.clock_col_ft(i), kn: x.clock_col_kn(i), flags: x.clock_col_flags(i) });
        return { cols, now: x.clock_now_col(), current: !!x.clock_has_current() };
      },
    },
    /** A station file on its own, for checking it against NOAA. */
    pack: {
      load(bytes) {
        toIo(bytes);
        const why = x.pack_load(bytes.length);
        return why ? text(why) : null;
      },
      hasCurrent() { return !!x.pack_has_current(); },
      height(t) { return x.pack_height(t >>> 0); },
      current(t) { return x.pack_current(t >>> 0); },
      /** The next high or low after t: {t, ft, high}, or null. */
      event(t) {
        const e = x.pack_event(t >>> 0);
        return e ? { t: e >>> 0, ft: x.ev_ft(), high: !!x.ev_high() } : null;
      },
      /** The moon's elongation from the sun at t: 0 new, 0.5 full, to 1. */
      elongation(t) { return (x.moon_elongation(Math.floor(t) >>> 0) >>> 0) / 2 ** 32; },
      /** The next slack in (t, t + within]: {t, toFlood}, or null. */
      slack(t, within) {
        const s = x.pack_slack(t >>> 0, within >>> 0);
        return s ? { t: s >>> 0, toFlood: !!x.slack_to_flood() } : null;
      },
    },
  };
}
