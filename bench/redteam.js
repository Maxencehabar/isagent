// Red-team ladder: replays increasingly evasive agent input against the detector and
// prints which signals still fire at each level. Input goes through CDP
// (Input.dispatchKeyEvent / Input.dispatchMouseEvent), the same transport a browser
// agent uses, so the page sees trusted events. These are test fixtures that emit
// events into a local page; they are not an agent and drive nothing on their own.
// Usage: node bench/redteam.js
const h = require("../test/helpers");

const rnd = (a, b) => a + Math.random() * (b - a);

// Replaces the Keyboard Map API so results do not depend on this machine's layout.
const AZERTY = { KeyQ: "a", KeyA: "q", KeyW: "z", KeyZ: "w" };
function fakeLayout(page) {
  return page.evaluateOnNewDocument((swap) => {
    const map = new Map([..."abcdefghijklmnopqrstuvwxyz"].map((c) => ["Key" + c.toUpperCase(), c]));
    for (const [k, v] of Object.entries(swap)) map.set(k, v);
    Object.defineProperty(navigator, "keyboard", { configurable: true, value: { getLayoutMap: async () => map } });
  }, AZERTY);
}

// The physical key a typist on the device's layout would press for a letter.
const layoutCode = (ch) => {
  const hit = Object.entries(AZERTY).find(([, v]) => v === ch.toLowerCase());
  return hit ? hit[0] : "Key" + ch.toUpperCase();
};

async function typeHumanized(cdp, text, layoutCorrect) {
  for (const ch of text) {
    const k = h.keyFor(ch);
    if (layoutCorrect && /[a-z]/i.test(ch)) k.code = layoutCode(ch);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...k, text: ch, unmodifiedText: ch });
    await h.sleep(rnd(55, 110));
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...k });
    await h.sleep(rnd(45, 140));
  }
}

const move = (cdp, x, y) => cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });

async function pressRelease(cdp, x, y, holdMs) {
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await h.sleep(holdMs);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
}

// Straight line, equal steps, steady ~8 ms cadence: the simplest "trail".
async function clickLinearTrail(cdp, from, to) {
  const steps = 24;
  for (let i = 1; i <= steps; i++) {
    await move(cdp, Math.round(from.x + ((to.x - from.x) * i) / steps), Math.round(from.y + ((to.y - from.y) * i) / steps));
    await h.sleep(8);
  }
  await pressRelease(cdp, to.x, to.y, 80);
}

// Curved, eased path with jitter, irregular cadence and an off-centre landing.
async function clickCurvedTrail(cdp, from, target) {
  const to = { x: target.x + rnd(-6, 6), y: target.y + rnd(-3, 3) };
  const ctrl = { x: (from.x + to.x) / 2 + rnd(-120, 120), y: (from.y + to.y) / 2 + rnd(-80, 80) };
  const steps = Math.round(rnd(22, 34));
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    const s = u * u * (3 - 2 * u);
    const x = (1 - s) * (1 - s) * from.x + 2 * (1 - s) * s * ctrl.x + s * s * to.x + rnd(-1.5, 1.5);
    const y = (1 - s) * (1 - s) * from.y + 2 * (1 - s) * s * ctrl.y + s * s * to.y + rnd(-1.5, 1.5);
    await move(cdp, Math.round(x * 10) / 10, Math.round(y * 10) / 10);
    await h.sleep(rnd(5, 18));
  }
  await h.sleep(rnd(40, 160));
  await pressRelease(cdp, Math.round(to.x), Math.round(to.y), rnd(60, 110));
}

const LEVELS = [
  ["T0 typing: batched, US key codes (Claude in Chrome today)", (cdp) => h.cdpType(cdp, "aqua wizard")],
  ["T1 typing: human timing, US key codes", (cdp) => typeHumanized(cdp, "aqua wizard", false)],
  ["T2 typing: human timing, layout-correct key codes", (cdp) => typeHumanized(cdp, "aqua wizard", true)],
  ["C0 click: teleport (Claude in Chrome today)", async (cdp, page) => {
    for (let i = 0; i < 3; i++) {
      const c = await h.center(page, ["#name", "#email", "#bio"][i]);
      await h.cdpClick(cdp, c.x, c.y);
      await h.sleep(300);
    }
  }],
  ["C1 click: straight trail + human hold", async (cdp, page) => {
    let from = { x: 900, y: 600 };
    for (const sel of ["#name", "#email", "#bio"]) {
      const c = await h.center(page, sel);
      await clickLinearTrail(cdp, from, c);
      from = c;
      await h.sleep(300);
    }
  }],
  ["C2 click: curved jittered trail + human hold", async (cdp, page) => {
    let from = { x: 900, y: 600 };
    for (const sel of ["#name", "#email", "#bio"]) {
      const c = await h.center(page, sel);
      await clickCurvedTrail(cdp, from, c);
      from = c;
      await h.sleep(300);
    }
  }],
];

(async () => {
  const ctx = await h.setup();
  const rows = [];
  for (const [label, act] of LEVELS) {
    const page = await ctx.browser.newPage();
    await page.setViewport({ width: 1200, height: 900 });
    await fakeLayout(page);
    await page.goto(`${ctx.base}/demo/index.html?environment=0`, { waitUntil: "load" });
    const cdp = await page.createCDPSession();
    await page.focus("#bio");
    await h.sleep(300);
    await act(cdp, page);
    await h.sleep(300);
    const r = await h.report(page);
    rows.push({ label, verdict: r.verdict, score: Math.round(r.score * 100) / 100, signals: Object.keys(r.signals).join(", ") || "—" });
    await page.close();
  }
  await ctx.teardown();
  for (const r of rows) console.log(`${r.verdict.padEnd(9)} ${String(r.score).padEnd(5)} ${r.label}\n          signals: ${r.signals}`);
})();
