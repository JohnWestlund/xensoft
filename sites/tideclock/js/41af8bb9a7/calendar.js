// The preview's calendar: a month of days with small signs for what makes one
// worth looking up (almanac.js). The browser's own date field can't show those.
// A dialog, worked by mouse or keyboard: arrows by day and week, Home and End
// along the week, Page Up and Down by month (with Shift, by year), Enter to
// choose, Escape to leave; the focus goes back to the button that opened it.
import { KINDS, daysIn, eventText, ofDay } from "./almanac.js";

const $ = (id) => document.getElementById(id);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// 12 x 12, in the text's colour
const SHAPES = {
  full: '<circle cx="6" cy="6" r="4.6" fill="currentColor"/>',
  new: '<circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" stroke-width="1.5"/>',
  high: '<path d="M6 1.2l4 5H2z" fill="currentColor"/><path d="M1 9.6q2.5-2 5 0t5 0" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  low: '<path d="M6 10.8l4-5H2z" fill="currentColor"/><path d="M1 2.6q2.5-2 5 0t5 0" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  season: '<circle cx="6" cy="6" r="2.3" fill="currentColor"/><path d="M6 .6v1.8M6 9.6v1.8M.6 6h1.8M9.6 6h1.8M2.2 2.2l1.2 1.2M8.6 8.6l1.2 1.2M9.8 2.2L8.6 3.4M3.4 8.6L2.2 9.8" stroke="currentColor" stroke-width="1.2"/>',
  current: '<path d="M1.5 2l4 4-4 4M6.5 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.7"/>',
  dst: '<circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M6 3.2V6l2 1.4" fill="none" stroke="currentColor" stroke-width="1.3"/>',
};
const sign = (kind) => `<svg class="sign ${kind}" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">${SHAPES[kind]}</svg>`;

const same = (a, b) => !!a && !!b && a.y === b.y && a.month === b.month && a.day === b.day;
const num = (d) => d.y * 10000 + d.month * 100 + d.day;
/** A day some days on (or back), as a date on the calendar. */
const plus = (d, n) => {
  const t = new Date(Date.UTC(d.y, d.month - 1, d.day + n));
  return { y: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
};
const weekday = (d) => new Date(Date.UTC(d.y, d.month - 1, d.day)).getUTCDay();
/** "Sat, Aug 14, 2027" */
export const shortDate = (d) => `${DAYS[weekday(d)].slice(0, 3)}, ${MONTHS[d.month - 1].slice(0, 3)} ${d.day}, ${d.y}`;

let opts = null;             // what open() was given
let at = null;               // the day with the focus
let shownKey = "";

/**
 * Opens the calendar. { chosen, today: {y, month, day}, years: [first, last], why: what sets those years,
 * events: async (y, month) -> almanac events, time: (t) -> text, hasCurrent, pick: (date) -> void, back: the element to focus after }
 */
export function openCalendar(o) {
  opts = o;
  at = clamp(o.chosen ?? o.today);
  shownKey = "";
  const years = $("cal-year");
  years.replaceChildren(...Array.from({ length: o.years[1] - o.years[0] + 1 }, (_, i) => new Option(String(o.years[0] + i))));
  $("cal-key").innerHTML = Object.entries(KINDS).filter(([k]) => k !== "current" || o.hasCurrent)
    .map(([k, name]) => `<li>${sign(k)} ${name}</li>`).join("");
  $("cal-today").disabled = num(o.today) < o.years[0] * 10000 || num(o.today) > o.years[1] * 10000 + 1231;
  $("cal").showModal();
  draw(true);
}

const clamp = (d) => (d.y < opts.years[0] ? { y: opts.years[0], month: 1, day: 1 } : d.y > opts.years[1] ? { y: opts.years[1], month: 12, day: 31 } : d);

/** Goes to a day, drawing its month if it's another. */
function go(d, focus = true) {
  at = clamp(d);
  draw(focus);
}
const byMonth = (n) => {
  const i = at.y * 12 + at.month - 1 + n, y = Math.floor(i / 12), month = (i % 12) + 1;
  return { y, month, day: Math.min(at.day, daysIn(y, month)) };
};

function draw(focus) {
  const { y, month } = at, key = `${y}-${month}`;
  if (key !== shownKey) {
    shownKey = key;
    $("cal-title").textContent = MONTHS[month - 1];
    $("cal-year").value = String(y);
    const first = weekday({ y, month, day: 1 }), n = daysIn(y, month);
    const rows = [];
    for (let i = -first; i < n; i += 7) {
      const tr = document.createElement("tr");
      for (let k = i; k < i + 7; k++) {
        const td = document.createElement("td");
        td.setAttribute("role", "gridcell");
        if (k >= 0 && k < n) td.append(dayButton({ y, month, day: k + 1 }));
        tr.append(td);
      }
      rows.push(tr);
    }
    $("cal-days").replaceChildren(...rows);
    const [a, b] = opts.years, starts = y === a && month === 1, ends = y === b && month === 12;
    $("cal-prev").disabled = starts;
    $("cal-next").disabled = ends;
    $("cal-end").textContent = starts ? `${opts.why} start in ${a}.` : ends ? `${opts.why} end in ${b}.` : "";
    $("cal-line").textContent = "";
    // the days first, then what's on them
    setTimeout(async () => {
      let events = [];
      try { events = await opts.events(y, month); } catch { /* none to show: the dates still work */ }
      if (shownKey === key) mark(events);
    }, 0);
  }
  for (const b of $("cal-days").querySelectorAll("button")) b.tabIndex = +b.dataset.day === at.day ? 0 : -1;
  if (focus) $("cal-days").querySelector(`[data-day="${at.day}"]`).focus();
  say(at.day);
}

function dayButton(d) {
  const b = document.createElement("button");
  b.type = "button";
  b.dataset.day = d.day;
  b.innerHTML = `<span>${d.day}</span><span class="signs"></span>`;
  b.setAttribute("aria-label", `${DAYS[weekday(d)]}, ${MONTHS[d.month - 1]} ${d.day}, ${d.y}`);
  if (same(d, opts.today)) b.setAttribute("aria-current", "date");
  b.setAttribute("aria-pressed", String(same(d, opts.chosen ?? opts.today)));
  b.addEventListener("click", () => choose(d));
  b.addEventListener("pointerenter", () => say(d.day));
  b.addEventListener("pointerleave", () => say(at.day));
  return b;
}

let monthEvents = [];
function mark(events) {
  monthEvents = events;
  for (const b of $("cal-days").querySelectorAll("button")) {
    const mine = ofDay(events, +b.dataset.day);
    b.querySelector(".signs").innerHTML = mine.slice(0, 2).map((e) => sign(e.kind)).join("");
    if (mine.length) b.setAttribute("aria-label", `${b.getAttribute("aria-label").split(". ")[0]}. ${mine.map((e) => eventText(e, opts.time)).join(". ")}`);
  }
  $("cal").dataset.ready = shownKey;
  say(at.day);
}

/** Under the month: everything about the day pointed at, or with the focus. */
function say(day) {
  const ready = $("cal").dataset.ready === shownKey;
  const mine = ready ? ofDay(monthEvents, day) : [];
  const d = { y: at.y, month: at.month, day };
  $("cal-line").textContent = `${shortDate(d)}${mine.length ? `: ${mine.map((e) => eventText(e, opts.time)).join("; ")}.` : ready ? ": nothing marked." : ""}`;
}

function choose(d) {
  opts.pick(d);
  $("cal").close();
}

$("cal-prev").addEventListener("click", () => go(byMonth(-1), false));
$("cal-next").addEventListener("click", () => go(byMonth(1), false));
$("cal-year").addEventListener("change", (e) => {
  const y = +e.target.value;
  go({ y, month: at.month, day: Math.min(at.day, daysIn(y, at.month)) }, false);
});
$("cal-today").addEventListener("click", () => choose(opts.today));
$("cal-close").addEventListener("click", () => $("cal").close());
$("cal").addEventListener("close", () => opts?.back?.focus());
$("cal-days").addEventListener("keydown", (e) => {
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -weekday(at), End: 6 - weekday(at) }[e.key];
  if (step !== undefined) { e.preventDefault(); go(plus(at, step)); return; }
  if (e.key === "PageUp" || e.key === "PageDown") {
    e.preventDefault();
    go(byMonth((e.key === "PageUp" ? -1 : 1) * (e.shiftKey ? 12 : 1)));
  }
});
