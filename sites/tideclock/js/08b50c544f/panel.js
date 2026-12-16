// The clock's 24 x 8 LED panel behind its copper front, drawn on a canvas.
// The hour marks are cut through the copper; the LEDs sit in a dark recess.

// the hour marks etched across the top of the case, one per column
export const MARKS = ["12", "•", "2", "•", "4", "•", "6", "•", "8", "•", "10", "•",
  "12", "•", "2", "•", "4", "•", "6", "•", "8", "•", "10", "•"];

/** Fills `fig` with the copper plate, the marks and a canvas; returns the canvas. */
export function buildPlate(fig, label) {
  const plate = document.createElement("div");
  plate.className = "plate";
  const marks = document.createElement("div");
  marks.className = "marks";
  marks.setAttribute("aria-hidden", "true");
  for (const m of MARKS) {
    const s = document.createElement("span");
    s.textContent = m;
    marks.append(s);
  }
  const win = document.createElement("div");
  win.className = "win";
  const cv = document.createElement("canvas");
  cv.setAttribute("role", "img");
  cv.setAttribute("aria-label", label);
  win.append(cv);
  plate.append(marks, win);
  // the clock's button hangs under the case, where it is on the real clock
  const hang = fig.querySelector(".hang");
  if (hang) {
    plate.classList.add("has-button");
    plate.append(hang);
    hang.hidden = false;
    // its halo pulses gently until the first press, or for 30 seconds
    hang.classList.add("beckon");
    const still = () => hang.classList.remove("beckon");
    setTimeout(still, 30000);
    hang.addEventListener("pointerdown", still, { once: true });
    hang.addEventListener("keydown", still, { once: true });
  }
  fig.prepend(plate);
  return cv;
}

/** Sizes the canvas to its box, for sharp LEDs on any screen. */
export function fitCanvas(cv) {
  const r = window.devicePixelRatio || 1;
  const w = cv.clientWidth || 600;
  cv.width = Math.round(w * r);
  cv.height = Math.round((w / 3) * r);
}

// LED shape, as fractions of the LED pitch: rounded squares, each in a black
// rounded-square hole a little larger than itself, in the dark recess behind
// the copper front (the page's .win), so the LEDs read clearly. The halo stays inside the LED's own cell, so it never spills onto
// its neighbours.
export const LED = { body: 0.62, bodyRadius: 0.14, hole: 0.76, holeRadius: 0.19, halo: 0.92, haloRadius: 0.2 };

function roundSquare(c, x, y, size, radius) {
  c.beginPath();
  c.roundRect(x - size / 2, y - size / 2, size, size, radius);
}

/**
 * rgb: 24 * 8 * 3 bytes as the clock sends them to its LEDs (already scaled by
 * its brightness). Shown as the eye sees them: undone brightness, gamma for
 * the screen, then a little dimmer at low brightness.
 */
export function drawPanel(cv, rgb, brightness = 25) {
  const c = cv.getContext("2d");
  const W = cv.width, H = cv.height, p = W / 24, oy = (H - p * 8) / 2;
  const gain = 100 / Math.max(1, brightness);
  const dim = 0.62 + 0.38 * Math.min(1, brightness / 100);
  c.clearRect(0, 0, W, H);
  for (let i = 0; i < 192; i++) {
    const x = (i % 24 + 0.5) * p, y = oy + (Math.floor(i / 24) + 0.5) * p;
    const v = [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]];
    c.fillStyle = "#050505";
    roundSquare(c, x, y, p * LED.hole, p * LED.holeRadius);
    c.fill();
    if (v[0] + v[1] + v[2] === 0) {
      c.fillStyle = "#121416";
      roundSquare(c, x, y, p * LED.body, p * LED.bodyRadius);
      c.fill();
      continue;
    }
    const g = v.map((k) => Math.round(255 * dim * Math.pow(Math.min(1, (k * gain) / 255), 1 / 2.2)));
    // the halo: brightest at the LED, fading to nothing at the cell's edge
    const halo = c.createRadialGradient(x, y, p * LED.body * 0.4, x, y, p * LED.halo * 0.6);
    halo.addColorStop(0, `rgba(${g},0.42)`);
    halo.addColorStop(1, `rgba(${g},0)`);
    c.fillStyle = halo;
    roundSquare(c, x, y, p * LED.halo, p * LED.haloRadius);
    c.fill();
    c.fillStyle = `rgb(${g})`;
    roundSquare(c, x, y, p * LED.body, p * LED.bodyRadius);
    c.fill();
  }
}
