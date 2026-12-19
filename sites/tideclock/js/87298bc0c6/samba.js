// Firmware updates over the clock's bootloader serial port: the SAM-BA
// commands the Seeed XIAO's UF2 bootloader answers, the same ones bossac and
// the Arduino IDE use to upload.
//
// What it writes: only the firmware's own flash, from APP_START up to where
// the new firmware ends. The bootloader (below APP_START) is never touched,
// and neither are the settings (from SETTINGS_START) or the station files
// after them, so both survive an update.
//
// The order makes an interruption safe: the first row (the firmware's start,
// which the bootloader checks before running it) is erased first and written
// last, after everything else has been read back and matched. Until then the
// clock stays in its bootloader whenever it's plugged in, and the update can
// simply be run again.

export const APP_START = 0x2000;
export const SETTINGS_START = 0x37e00;   // firmware/src/store.cpp: settings, then station files at 0x38000
const FLASH_SIZE = 0x40000;              // SAMD21G18: 256 KB
const ROW = 256, PAGE = 64;

const NVMCTRL = 0x41004000;
const NVM_CTRLA = NVMCTRL, NVM_PARAM = NVMCTRL + 0x08, NVM_INTFLAG = NVMCTRL + 0x14;
const NVM_STATUS = NVMCTRL + 0x18, NVM_ADDR = NVMCTRL + 0x1c;
const NVM_ERASE_ROW = 0xa502;            // CMDEX key 0xA5, command ER
const NVM_ERRORS = 0x1c;                 // STATUS: PROGE, LOCKE, NVME
const DSU_DID = 0x41002018;
const AIRCR = 0xe000ed0c, SYSRESETREQ = 0x05fa0004;
// Measured on the clock's bootloader (v1.1 [Arduino:XYZ], 2019): it returns garbage for a block read
// of 64 bytes or more. Writes go to RAM a kilobyte at a time.
const RAM_BUFFER = 0x20004000, CHUNK = 1024;
const READ_CHUNK = 60;

const UF2_MAGIC0 = 0x0a324655, UF2_MAGIC1 = 0x9e5d5157, UF2_MAGIC_END = 0x0ab16f30;
const UF2_NOT_MAIN_FLASH = 0x1, UF2_FAMILY_PRESENT = 0x2000, FAMILY_SAMD21 = 0x68ed2b88;

export class FlashError extends Error {}

const hex8 = (n) => (n >>> 0).toString(16).toUpperCase().padStart(8, "0");

/** A .uf2 file as one image: {start, data}, data padded to whole rows with 0xFF. */
export function parseUf2(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!u8.length || u8.length % 512) throw new FlashError("that isn't a .uf2 file (its size isn't whole 512-byte blocks)");
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const parts = [];
  for (let off = 0; off < u8.length; off += 512) {
    if (dv.getUint32(off, true) !== UF2_MAGIC0 || dv.getUint32(off + 4, true) !== UF2_MAGIC1
        || dv.getUint32(off + 508, true) !== UF2_MAGIC_END) throw new FlashError(`block ${off / 512} of the .uf2 file is damaged`);
    const flags = dv.getUint32(off + 8, true);
    if (flags & UF2_NOT_MAIN_FLASH) continue;
    if ((flags & UF2_FAMILY_PRESENT) && dv.getUint32(off + 28, true) !== FAMILY_SAMD21) {
      throw new FlashError("the .uf2 file is for another kind of board");
    }
    const addr = dv.getUint32(off + 12, true), size = dv.getUint32(off + 16, true);
    if (size > 476) throw new FlashError(`block ${off / 512} of the .uf2 file is damaged`);
    parts.push([addr, u8.subarray(off + 32, off + 32 + size)]);
  }
  if (!parts.length) throw new FlashError("the .uf2 file holds no firmware");
  const start = Math.min(...parts.map(([a]) => a));
  const end = Math.max(...parts.map(([a, d]) => a + d.length));
  if (start !== APP_START) throw new FlashError(`the firmware starts at 0x${start.toString(16)}, not 0x${APP_START.toString(16)}`);
  if (end > SETTINGS_START) throw new FlashError("the firmware is too big: it would overwrite the clock's settings");
  const data = new Uint8Array(Math.ceil((end - start) / ROW) * ROW).fill(0xff);
  for (const [a, d] of parts) data.set(d, a - start);
  return { start, data };
}

/** Bytes in and out of a Web Serial port, with timeouts. */
export class SerialIO {
  constructor(port) { this.port = port; this.buf = new Uint8Array(0); this.wake = null; this.done = false; }

  async open() {
    await this.port.open({ baudRate: 115200 });      // USB: the rate is ignored. Never 1200 (that's the restart request)
    // the bootloader may send only while DTR is up: raise it, whatever the browser's default
    try { await this.port.setSignals({ dataTerminalReady: true, requestToSend: true }); } catch { /* not every platform */ }
    this.writer = this.port.writable.getWriter();
    this.reader = this.port.readable.getReader();
    (async () => {
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          const b = new Uint8Array(this.buf.length + value.length);
          b.set(this.buf); b.set(value, this.buf.length);
          this.buf = b;
          this.wake?.();
        }
      } catch { /* the port went away */ }
      this.done = true;
      this.wake?.();
    })();
  }

  write(bytes) { return this.writer.write(typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes); }

  /** Waits ms, then forgets whatever arrived. */
  async drain(ms) { await new Promise((r) => setTimeout(r, ms)); this.buf = new Uint8Array(0); }

  /** Exactly n bytes, or a FlashError after ms. */
  async read(n, ms = 2000) {
    const until = Date.now() + ms;
    while (this.buf.length < n) {
      if (this.done) throw new FlashError("the clock went away");
      const left = until - Date.now();
      if (left <= 0) throw new FlashError("the bootloader stopped answering");
      await new Promise((r) => { const t = setTimeout(r, left); this.wake = () => { clearTimeout(t); r(); }; });
    }
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return out;
  }

  async close() {
    try { await this.reader?.cancel(); } catch { /* gone */ }
    try { this.reader?.releaseLock(); } catch { /* gone */ }
    try { this.writer?.releaseLock(); } catch { /* gone */ }
    try { await this.port.close(); } catch { /* gone */ }
  }
}

/** The bootloader's SAM-BA commands, in its binary mode. */
export class SamBA {
  constructor(io) { this.io = io; }

  async until(end, ms = 2000, max = 256) {
    let s = "";
    while (!s.endsWith(end)) {
      if (s.length > max) throw new FlashError(`the bootloader answered something unexpected: ${JSON.stringify(s.slice(0, 40))}`);
      s += String.fromCharCode((await this.io.read(1, ms))[0]);
    }
    return s.slice(0, -end.length);
  }

  /**
   * Binary mode, then the bootloader's version line. ms: how long to wait for the
   * version. The XIAO's bootloader (v1.1 [Arduino:XYZ], 2019) is in binary mode
   * already and says nothing to "N#", and ends its version line with a zero
   * byte: anything stray is dropped before and after, so answers stay in step.
   */
  async start(ms = 2000) {
    await this.io.write("N#");
    await this.io.drain(150);
    await this.io.write("V#");
    const v = (await this.until("\n\r", ms)).trim();
    await this.io.drain(100);
    return v;
  }

  async readWord(addr) {
    await this.io.write(`w${hex8(addr)},4#`);
    const b = await this.io.read(4);
    return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
  }

  writeWord(addr, value) { return this.io.write(`W${hex8(addr)},${hex8(value)}#`); }

  async readBytes(addr, n) {
    await this.io.write(`R${hex8(addr)},${hex8(n)}#`);
    return this.io.read(n, 4000);
  }

  /**
   * The bootloader reads a block's data from the USB packet after its command,
   * and treats whatever followed the command in the same packet as more
   * commands: so the command goes alone, then a pause, then the data, in
   * whole 64-byte packets so nothing is left over.
   */
  async toRam(addr, bytes) {
    if (bytes.length % 64) throw new FlashError("a block must be whole 64-byte packets");
    await this.io.write(`S${hex8(addr)},${hex8(bytes.length)}#`);
    await new Promise((r) => setTimeout(r, 50));
    await this.io.write(bytes);
  }

  /** Copies bytes from RAM_BUFFER into flash at dst (rows erased first). */
  async copyToFlash(dst, n) {
    await this.io.write(`Y${hex8(RAM_BUFFER)},0#`);
    await this.until("Y\n\r");
    await this.io.write(`Y${hex8(dst)},${hex8(n)}#`);
    await this.until("Y\n\r", 5000);
  }

  async eraseRow(addr) {
    if (addr < APP_START || addr + ROW > SETTINGS_START || addr % ROW) throw new FlashError(`refusing to erase 0x${addr.toString(16)}`);
    await this.writeWord(NVM_ADDR, addr >>> 1);          // in 16-bit words
    await this.writeWord(NVM_CTRLA, NVM_ERASE_ROW);
    await this.ready();
  }

  async ready() {
    for (let i = 0; i < 200; i++) {
      if (await this.readWord(NVM_INTFLAG) & 1) {
        const status = await this.readWord(NVM_STATUS);
        if (status & NVM_ERRORS) throw new FlashError(`the flash refused (status 0x${status.toString(16)})`);
        return;
      }
    }
    throw new FlashError("the flash didn't finish erasing");
  }

  /** Restarts the clock: with its firmware complete, it starts that. The port goes away. */
  reset() { return this.writeWord(AIRCR, SYSRESETREQ); }
}

/**
 * Writes image ({start, data} from parseUf2) through sam (a SamBA, after
 * start()), reads it back, and restarts the clock. progress(fraction, words).
 */
export async function flash(sam, image, progress = () => {}) {
  const { start, data } = image;
  if (start !== APP_START || start + data.length > SETTINGS_START || data.length % ROW) throw new FlashError("not a firmware image");

  // the right chip: a SAMD21 with 256 KB of flash in 64-byte pages
  const did = await sam.readWord(DSU_DID);
  const param = await sam.readWord(NVM_PARAM);
  const pages = param & 0xffff, pageSize = 8 << ((param >>> 16) & 7);
  if ((did >>> 28) !== 1 || ((did >>> 23) & 0x1f) !== 0 || ((did >>> 16) & 0x3f) !== 1
      || pages * pageSize !== FLASH_SIZE || pageSize !== PAGE) {
    throw new FlashError(`this isn't the clock's chip (DID 0x${did.toString(16)}, ${pages} × ${pageSize}-byte pages)`);
  }
  await sam.writeWord(NVM_STATUS, NVM_ERRORS);           // clear any old error flags

  const total = data.length;
  let done = 0;
  const step = (n, words) => { done += n; progress(Math.min(1, done / (3 * total)), words); };

  // 1. the first row: erased now, so a half-written firmware never starts
  progress(0, "Erasing the old firmware's start");
  await sam.eraseRow(start);

  // 2. everything after it, a chunk at a time: erase its rows, then write it
  for (let off = ROW; off < total; off += CHUNK) {
    const n = Math.min(CHUNK, total - off);
    for (let r = 0; r < n; r += ROW) await sam.eraseRow(start + off + r);
    step(n, "Erasing and writing");
    await sam.toRam(RAM_BUFFER, data.subarray(off, off + n));
    await sam.copyToFlash(start + off, n);
    step(n, "Erasing and writing");
  }

  // 3. read it all back
  const check = async (from, to) => {
    for (let off = from; off < to; off += READ_CHUNK) {
      const n = Math.min(READ_CHUNK, to - off);
      const got = await sam.readBytes(start + off, n);
      for (let i = 0; i < n; i++) {
        if (got[i] !== data[off + i]) throw new FlashError(`the firmware didn't read back right at 0x${(start + off + i).toString(16)}`);
      }
      step(n, "Checking");
    }
  };
  await check(ROW, total);

  // 4. the first row last, then check it, then restart into the new firmware
  progress(Math.min(1, done / (3 * total)), "Finishing");
  await sam.toRam(RAM_BUFFER, data.subarray(0, ROW));
  await sam.copyToFlash(start, ROW);
  step(2 * ROW, "Finishing");
  await check(0, ROW);
  progress(1, "Restarting the clock");
  await sam.reset();
}
