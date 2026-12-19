// Can this browser talk to the clock over USB? Web Serial is the only way a web
// page can, and only Chrome and Edge on a computer have it. The check goes by
// the feature itself (any browser that has it passes); the browser's name only
// chooses what to tell the person to switch to.

export const CHROME = "https://www.google.com/chrome/";
export const EDGE = "https://www.microsoft.com/edge";

/**
 * null when USB works here, else { browser, title, text, computer }:
 * computer is true when the fix is another browser on this same computer,
 * false when it takes a computer (phones and tablets).
 */
export function browserVerdict({ ua = "", hasSerial = false, secure = true, touchPoints = 0, brave = false } = {}) {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  const android = /Android/.test(ua);
  if (hasSerial && secure && !ios && !android) return null;
  const pass = "Everything else on this page still works here: finding stations, building and checking a station file, downloading it, and the preview.";

  if (ios) {
    return {
      browser: "iPhone or iPad", computer: false,
      title: "An iPhone or iPad can't connect to the clock",
      text: `No browser on iPhone or iPad can open a USB serial port, Chrome and Edge included: on iOS they all use Safari's engine, which has no USB serial. Plug the clock into a Windows, Mac, Linux or ChromeOS computer and open this page in Chrome or Microsoft Edge there. ${pass}`,
    };
  }
  if (android) {
    return {
      browser: "Android", computer: false,
      title: "An Android phone or tablet can't connect to the clock",
      text: `Browsers on Android can't open the clock's USB serial port. Plug the clock into a Windows, Mac, Linux or ChromeOS computer and open this page in Chrome or Microsoft Edge there. ${pass}`,
    };
  }
  const edge = /Edg\//.test(ua);
  const opera = /OPR\/|Opera/.test(ua);
  const samsung = /SamsungBrowser/.test(ua);
  const vivaldi = /Vivaldi/.test(ua);
  const firefox = /Firefox\//.test(ua);
  const chrome = /Chrome\//.test(ua) && !edge && !opera && !samsung && !vivaldi && !brave;
  const safari = /Safari\//.test(ua) && !/Chrome\/|Chromium\//.test(ua) && !firefox;

  if (!secure) {
    return {
      browser: "insecure page", computer: true,
      title: "Open this page over https to connect the clock",
      text: `Browsers allow USB serial only on secure pages. Open https://tideclock.xensoft.com/setup/ in Chrome or Microsoft Edge. ${pass}`,
    };
  }
  const name = firefox ? "Firefox" : safari ? "Safari" : brave ? "Brave" : opera ? "Opera" : vivaldi ? "Vivaldi"
    : samsung ? "Samsung Internet" : edge ? "Microsoft Edge" : chrome ? "Chrome" : "This browser";
  if (chrome || edge) {
    return {
      browser: name, computer: true,
      title: `This copy of ${name} has USB serial turned off`,
      text: `${name} 89 and later can connect to the clock, but here it can't: it's an older version, or your organization has turned the feature off. Update ${name}, or use Chrome or Microsoft Edge on another computer. ${pass}`,
    };
  }
  const subject = name === "This browser" ? "This browser" : name;
  return {
    browser: name, computer: true,
    title: `${subject} can't connect to the clock: switch to Chrome or Microsoft Edge`,
    text: `Connecting needs USB serial (Web Serial), which ${name === "This browser" ? "this browser doesn't" : `${name} doesn't`} offer. Open this page in Google Chrome or Microsoft Edge on this computer: both are free, for Windows, Mac and Linux, and ChromeOS has Chrome built in. ${pass}`,
  };
}

/** The verdict for the browser this runs in. */
export function thisBrowser() {
  return browserVerdict({
    ua: navigator.userAgent,
    hasSerial: "serial" in navigator,
    secure: window.isSecureContext,
    touchPoints: navigator.maxTouchPoints || 0,
    brave: !!navigator.brave,
  });
}

/** Fills a banner element (hidden until needed) and returns the verdict. */
export function showBrowserBanner(el) {
  const v = thisBrowser();
  if (!v || !el) return v;
  el.textContent = "";
  const h = document.createElement("p");
  h.className = "bb-title";
  h.textContent = v.title;
  const p = document.createElement("p");
  p.textContent = v.text;
  el.append(h, p);
  if (v.computer) {
    const links = document.createElement("p");
    links.className = "bb-links";
    for (const [label, href] of [["Get Google Chrome", CHROME], ["Get Microsoft Edge", EDGE]]) {
      const a = document.createElement("a");
      a.className = "btn quiet";
      a.href = href;
      a.rel = "noopener";
      a.textContent = label;
      links.append(a);
    }
    el.append(links);
  }
  el.hidden = false;
  return v;
}
