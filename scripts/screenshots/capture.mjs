// Takes the screenshots in docs/images from the `pnpm dev` preview, so they
// can be redone after the screen changes instead of going stale. The
// programmer, chip and dump in them are the preview's pretend ones
// (src/dev/): nobody's firmware or serial number ends up in the repo.
//
//   pnpm dev                                  # in one terminal
//   node scripts/screenshots/capture.mjs      # in another; Node 22 or newer
//
// Give it names to take only those: `… capture.mjs inspect picker`. It
// drives an installed Chrome; set CHROME if yours is somewhere else.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = process.env.APP_URL ?? "http://localhost:1420/";
const OUT = fileURLToPath(new URL("../../docs/images/", import.meta.url));
const CHROME =
  process.env.CHROME ??
  {
    darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    win32: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  }[process.platform] ??
  "google-chrome";

const CHIP = ["Auto", "=W25Q32BV@SOIC8"];

/**
 * What to take. `steps` are button names to press in order: `=` in front
 * matches the start of any clickable thing, `wait:` waits for text,
 * `tick` ticks the wiring checklist, `find:` picks a chip by searching for it. `pick` picks the pretend chip, `read`
 * also reads and verifies it. `crop` keeps only the panel with that label.
 */
const SHOTS = {
  "main-dark": { steps: ["read"], dark: true },
  "main-light": { steps: ["read"], dark: false },
  "write-confirm": { steps: ["read", "Write", "wait:Don't write"], dark: true },
  "verify-differences": { steps: ["pick", "Open…", "wait:Unmodified", "Verify", "wait:Verify failed"], dark: true, height: 1000 },
  inspect: { steps: ["read", "Inspect", "wait:squashfs"], dark: true, height: 1500, crop: "Contents" },
  picker: { query: "?also=t76", steps: ["pick"], dark: true, crop: "Programmer" },
  // A 1468×1080 window at 1.25 display scale and 125% text: a bench on a stream.
  stream: {
    query: "?programmer=t76&also=t48",
    steps: ["wait:firmware", "Choose file…", "wait:chosen here", "read"],
    dark: true,
    width: 939,
    height: 668,
    scale: 1.5625,
  },
  "logic-test": { query: "?chip=logic", steps: ["wait:firmware", "find:7400", "Test", "wait:7400 failed"], dark: true, height: 640 },
  "laptop-ec": { steps: ["Laptop EC", "wait:CH341A connected", "tick", "Identify", "wait:answered", "Back up", "wait:Backup saved"], dark: true },
};

class Page {
  #socket;
  #next = 1;
  #waiting = new Map();
  constructor(socket) {
    this.#socket = socket;
    socket.addEventListener("message", ({ data }) => {
      const { id, result, error } = JSON.parse(data);
      const waiter = this.#waiting.get(id);
      if (!waiter) return;
      this.#waiting.delete(id);
      if (error) waiter.reject(new Error(error.message));
      else waiter.resolve(result);
    });
  }
  send(method, params = {}) {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async run(expression) {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? "page error");
    return result.value;
  }
  /** Try `expression` until it gives something truthy. */
  async until(expression, what) {
    for (let tries = 0; tries < 200; tries++) {
      if (await this.run(expression)) return;
      await sleep(100);
    }
    const text = await this.run("document.body.innerText");
    throw new Error(`Gave up waiting for ${what}. On screen:\n${text.slice(0, 1500)}`);
  }
  press(name) {
    const loose = name.startsWith("=");
    const label = JSON.stringify(loose ? name.slice(1) : name);
    return this.until(
      `(() => {
        const all = [...document.querySelectorAll("button, [role=option], [role=tab]")];
        const hit = all.find((el) => !el.disabled && (${loose}
          ? el.textContent.trim().startsWith(${label})
          : el.textContent.trim() === ${label}));
        hit?.click();
        return Boolean(hit);
      })()`,
      `a button called ${label}`,
    );
  }
  see(text) {
    return this.until(`document.body.innerText.includes(${JSON.stringify(text)})`, `"${text}"`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function step(page, name) {
  if (name === "pick" || name === "read") {
    await page.see("firmware");
    for (const button of CHIP) await page.press(button);
    await page.see("Clear chip");
  }
  if (name === "read") {
    await page.press("Read");
    await page.see("Not saved to a file");
    await page.press("Verify");
    return page.see("Verify passed");
  }
  if (name === "pick") return;
  if (name === "tick") {
    return page.run('document.querySelectorAll("[aria-label=Wiring] input[type=checkbox]").forEach((box) => box.click())');
  }
  if (name.startsWith("wait:")) return page.see(name.slice(5));
  if (name.startsWith("find:")) {
    const part = name.slice(5);
    await page.run(`(() => {
      const box = document.querySelector("[aria-label=Chip] input[role=combobox]");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, ${JSON.stringify(part)});
      box.dispatchEvent(new Event("input", { bubbles: true }));
      box.focus();
    })()`);
    await page.until(`Boolean(document.querySelector("[role=option]"))`, `a chip called ${part}`);
    await page.run(`document.querySelector("[aria-label=Chip] input[role=combobox]").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))`);
    return page.see("Clear chip");
  }
  return page.press(name);
}

async function take(page, name, { query = "", steps, dark, width = 1280, height = 900, scale = 2, crop }) {
  await page.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: scale,
    mobile: false,
  });
  await page.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }],
  });
  await page.send("Page.navigate", { url: APP + query });
  await sleep(500);
  await page.run("localStorage.clear()");
  await page.send("Page.reload");
  await sleep(500);
  for (const one of steps) await step(page, one);
  await sleep(400);
  // The preview ships a broken theme on purpose, to show how that's reported.
  await page.run(`document.querySelectorAll(".appearance-notes").forEach((el) => el.remove())`);
  let { data } = await page.send("Page.captureScreenshot", { format: "png" });
  if (crop) {
    // Cut from the whole shot: Chrome's own `clip` drops to 1x on a small one.
    data = await page.run(`(async () => {
      const box = [...document.querySelectorAll("[aria-label=${crop}]")]
        .map((el) => el.getBoundingClientRect())
        .sort((a, b) => a.width * a.height - b.width * b.height)[0];
      const [x, y, w, h] = [box.x - 8, box.y - 8, box.width + 16, box.height + 16].map((n) => Math.round(n * ${scale}));
      const shot = await createImageBitmap(await (await fetch("data:image/png;base64,${data}")).blob());
      const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
      canvas.getContext("2d").drawImage(shot, x, y, w, h, 0, 0, w, h);
      return canvas.toDataURL("image/png").split(",")[1];
    })()`);
  }
  await writeFile(path.join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`docs/images/${name}.png`);
}

const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !(name in SHOTS));
if (unknown.length > 0) {
  console.error(`No shot called ${unknown.join(", ")}. There's: ${Object.keys(SHOTS).join(", ")}`);
  process.exit(1);
}

const profile = await mkdtemp(path.join(tmpdir(), "burnwright-shots-"));
const chrome = spawn(
  CHROME,
  ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--hide-scrollbars", "about:blank"],
  { stdio: ["ignore", "ignore", "pipe"] },
);
try {
  const port = await new Promise((resolve, reject) => {
    chrome.on("error", reject);
    chrome.on("exit", () => reject(new Error("Chrome closed before it was ready")));
    chrome.stderr.on("data", (chunk) => {
      const found = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(chunk);
      if (found) resolve(found[1]);
    });
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const socket = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  const page = new Page(socket);
  await page.send("Page.enable");
  for (const [name, shot] of Object.entries(SHOTS)) {
    if (wanted.length === 0 || wanted.includes(name)) await take(page, name, shot);
  }
  socket.close();
} finally {
  const closed = new Promise((resolve) => chrome.once("exit", resolve));
  chrome.kill();
  await closed;
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
