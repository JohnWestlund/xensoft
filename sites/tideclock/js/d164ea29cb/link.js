// The clock's USB line protocol (core/link.h), over Web Serial or over the
// simulated clock in core.wasm. One command a line; the answer is the first
// line that starts OK or ERR (anything else is a log line, skipped).

export class LinkError extends Error {}

export const SEEED_VID = 0x2886;

/** a < b for versions like "1.2" and "1.10"; null (unknown, 1.1 or earlier) is older than any. */
export function olderVersion(a, b) {
  if (b == null) return false;
  if (a == null) return true;
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  }
  return false;
}

/** Lines in and out of a real clock, through the browser's Web Serial API. */
export class SerialTransport {
  constructor(port) {
    this.port = port;
    this.lines = [];
    this.waiters = [];
    this.closed = false;
  }

  static supported() { return typeof navigator !== "undefined" && "serial" in navigator; }

  async open() {
    // 115200: USB serial ignores the rate. Never 1200: that restarts the clock into its bootloader.
    await this.port.open({ baudRate: 115200 });
    this.writer = this.port.writable.getWriter();
    this.reader = this.port.readable.getReader();
    this.pump();
  }

  async pump() {
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          this.deliver(buf.slice(0, i).replace(/\r$/, ""));
          buf = buf.slice(i + 1);
        }
      }
    } catch {
      // unplugged, or closed
    }
    this.closed = true;
    for (const w of this.waiters.splice(0)) w(null);
  }

  deliver(line) {
    const w = this.waiters.shift();
    if (w) w(line); else this.lines.push(line);
  }

  write(line) { return this.writer.write(new TextEncoder().encode(line + "\n")); }

  /** The next line, or null when the port closes or nothing comes in time. */
  readLine(ms) {
    if (this.lines.length) return Promise.resolve(this.lines.shift());
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      const w = (line) => { clearTimeout(timer); resolve(line); };
      const timer = setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        resolve(null);
      }, ms);
      this.waiters.push(w);
    });
  }

  drain() { this.lines.length = 0; }

  async close() {
    try { await this.reader?.cancel(); } catch { /* already gone */ }
    try { this.reader?.releaseLock(); } catch { /* already gone */ }
    try { this.writer?.releaseLock(); } catch { /* already gone */ }
    try { await this.port.close(); } catch { /* already closed */ }
    this.closed = true;
  }

  /**
   * The bootloader request: the port opened at 1200 baud, then closed. Our
   * firmware restarts into the UF2 bootloader (the drive appears) without
   * erasing anything. Only call it once HELLO has shown it's our firmware:
   * the maker's firmware erases its first flash row on the same request.
   */
  async bootloader() {
    await this.close();
    await this.port.open({ baudRate: 1200 });
    try { await this.port.setSignals({ dataTerminalReady: false }); } catch { /* not every platform */ }
    await new Promise((r) => setTimeout(r, 300));   // the firmware acts once the request has stood 100 ms
    await this.port.close();
  }
}

/** The simulated clock in core.wasm: the same protocol, answered at once. */
export class SimTransport {
  constructor(core) { this.core = core; this.lines = []; this.closed = false; }
  async open() {}
  async write(line) { this.core.clock.send(line, (reply) => this.lines.push(reply)); }
  async readLine() { return this.lines.length ? this.lines.shift() : null; }
  drain() { this.lines.length = 0; }
  async close() {}
}

/** Settings text ("screens=graph,clock rotate=10 ...") as an object of strings. */
export function parseSettings(text) {
  const out = {};
  for (const item of text.trim().split(/\s+/)) {
    const i = item.indexOf("=");
    if (i > 0) out[item.slice(0, i)] = item.slice(i + 1);
  }
  return out;
}

export class Link {
  constructor(transport) {
    this.t = transport;
    this.queue = Promise.resolve();
    this.waiting = 0;        // commands sent or in line
  }

  /** Nothing is being sent or waits to be. */
  get idle() { return this.waiting === 0; }

  /** One command; resolves with what follows "OK ", rejects with the clock's ERR. */
  cmd(line, ms = 5000) {
    const run = async () => {
      this.t.drain();
      await this.t.write(line);
      for (;;) {
        const reply = await this.t.readLine(ms);
        if (reply === null) throw new LinkError(`No answer to ${line.split(" ")[0]}. Is the clock still connected?`);
        if (reply === "OK" || reply.startsWith("OK ")) return reply.slice(3);
        if (reply.startsWith("ERR")) throw new LinkError(reply.slice(4) || "error");
      }
    };
    this.waiting++;
    const p = this.queue.then(run, run).finally(() => { this.waiting--; });
    this.queue = p.catch(() => {});
    return p;
  }

  /** "tidal-lock 1 slot 16128 pack 3 fw 1.3"; refuses anything that isn't our firmware. */
  async hello() {
    const h = await this.cmd("HELLO", 2000);
    if (!h.startsWith("tidal-lock")) throw new LinkError(`This isn't a tide clock running the setup firmware (it says "${h}").`);
    // the newest station file version it reads: firmware before 1.2 doesn't say, and reads version 2 only
    const m = / pack (\d+)/.exec(h);
    this.packVersion = m ? parseInt(m[1], 10) : 2;
    // its firmware version: said from 1.3; 1.2 says only "pack 3"; null for 1.1 and earlier
    const f = / fw (\S+)/.exec(h);
    this.fwVersion = f ? f[1] : this.packVersion >= 3 ? "1.2" : null;
    return h;
  }

  /** {station, current, years, source}, as INFO prints them. */
  async info() { return parseSettings(await this.cmd("INFO")); }
  async get() { return parseSettings(await this.cmd("GET")); }

  /** Applies at once on the clock; kept only after save(). */
  set(values) {
    const parts = Object.entries(values).map(([k, v]) => `${k}=${v}`);
    return parts.length ? this.cmd(`SET ${parts.join(" ")}`) : Promise.resolve("");
  }

  save() { return this.cmd("SAVE"); }
  /** The clock shows a screen for 20 s; no setting changes. Refused when it can't just now. */
  show(screen) { return this.cmd(`SHOW ${screen}`); }
  /** Firmware 1.7 and later: back to the saved settings; answers with all of them, as GET does. */
  async revert() { return parseSettings(await this.cmd("REVERT")); }
  defaults() { return this.cmd("DEFAULTS"); }
  clear() { return this.cmd("CLEAR", 10000); }

  /** Sends a station file in 64-byte lines; the clock checks it and keeps the old one if anything fails. */
  async push(blob, crc, progress = () => {}) {
    await this.cmd(`BEGIN ${blob.length} ${(crc >>> 0).toString(16).padStart(8, "0")}`, 10000);
    try {
      for (let off = 0; off < blob.length; off += 64) {
        const hex = Array.from(blob.subarray(off, off + 64), (b) => b.toString(16).padStart(2, "0")).join("");
        await this.cmd(`DATA ${off} ${hex}`);
        progress(Math.min(1, (off + 64) / blob.length));
      }
      return await this.cmd("END", 10000);
    } catch (e) {
      await this.cmd("ABORT").catch(() => {});
      throw e;
    }
  }
}
