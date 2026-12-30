// Run from apps/web after building the offline HTML. Local auth and API
// doubles, real React host, worker, browser storage and production game.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "tailwindcss";

const css = await postcss([tailwind({ content: ["./components/humdingers/*.tsx"] })])
  .process("@tailwind base; @tailwind utilities;", { from: undefined });
const js = await build({
  stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
    import {createRoot} from 'react-dom/client';
    import {DownloadGame, IconLaunch} from './components/humdingers/DownloadGame';
    import {HumdingersHost} from './components/humdingers/HumdingersHost';
    import {HumdingersSync} from './components/humdingers/HumdingersSync';
    const params = new URLSearchParams(location.search);
    createRoot(document.getElementById('root')).render(location.pathname === "/settings" ? <DownloadGame /> :
      params.has("sync") ? <HumdingersSync bridge /> :
      params.has("launch") ? <IconLaunch><HumdingersHost /></IconLaunch> : <HumdingersHost />);
  ` },
  bundle: true, write: false, jsx: "automatic",
  banner: { js: "var process = { env: {} };" },
  define: { "process.env.NEXT_PUBLIC_API_BASE": '"/api"', "process.env.NODE_ENV": '"production"' },
  plugins: [{ name: "test-doubles", setup(b) {
    b.onResolve({ filter: /@clerk\/nextjs|LazyReportIssueModal/ }, args => ({ path: args.path, namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: `
      export const useAuth=()=>({userId:"user_1",isSignedIn:true,isLoaded:true,getToken:async()=>"local"});
      export const LazyReportIssueModal=()=>null;
    ` }));
  } }],
});
const calls = [];
const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path.startsWith("/api/")) {
    let body = "";
    for await (const part of req) body += part;
    if (body) calls.push({ path, data: JSON.parse(body) });
    res.setHeader("Content-Type", "application/json");
    const data = JSON.stringify({ fmt: "humdingers-save", v: 3, meta: { when: 100, chapter: 2 }, state: {} });
    return res.end(JSON.stringify({ saves: [{slot:"0", when:100, data}], isAdmin: false }));
  }
  if (path === "/play/humdingers" || path === "/settings") {
    res.setHeader("Content-Type", "text/html");
    return res.end(`<!doctype html><meta name=viewport content="width=device-width"><style>${css.css}</style><div id=root></div><script src="/host.js"></script>`);
  }
  if (path === "/host.js") {
    res.setHeader("Content-Type", "application/javascript");
    return res.end(js.outputFiles[0].contents);
  }
  if (path === "/sw.js" || path === "/offline.html" || /^\/play\/[a-z0-9-]+\.(js|html|png|webmanifest)$/.test(path)) {
    const types = { js: "application/javascript", png: "image/png", webmanifest: "application/manifest+json" };
    res.setHeader("Content-Type", types[path.split(".").pop()] || "text/html");
    return res.end(readFileSync("public" + path));
  }
  res.writeHead(404).end();
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const url = "http://127.0.0.1:" + server.address().port + "/play/humdingers";
const browser = await chromium.launch();
try {
  for (const [name, width, height] of [["desktop", 1280, 720], ["phone", 390, 844], ["tablet", 1024, 768]]) {
    const mobile = name !== "desktop";
    calls.length = 0;
    const ctx = await browser.newContext({ isMobile: mobile, hasTouch: mobile,
      userAgent: name === "phone" ? "Android Chrome/130 Mobile" : name === "tablet" ? "iPad Safari" : undefined,
      viewport: { width, height } });
    async function open(target = url) {
      const page = await ctx.newPage();
      page.on("pageerror", err => console.error(err));
      await page.goto(target);
      await page.waitForFunction(() => document.querySelector("iframe")?.contentWindow.G?.booted, null, {timeout: 15000});
      return page;
    }
    if (name === "phone") await ctx.addInitScript(() => localStorage.setItem("humdingers.touch.play", "controller"));
    const settings = await ctx.newPage();
    settings.on("pageerror", err => console.error(err));
    const settingsUrl = new URL("/settings?tab=account#humdingers", url).href;
    await settings.goto(settingsUrl);
    await settings.evaluate(async () => {
      await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
    });
    assert.equal(await settings.getByText("Add app icon").count(), 0);
    const download = settings.getByRole("button", { name: /Download Humdingers/ });
    if (mobile) await download.tap({ timeout: 8000 });
    else await download.click({ timeout: 8000 });
    await settings.getByText("Offline ready", { exact: true }).waitFor({timeout:10000});
    assert(await settings.evaluate(() => !!localStorage.getItem("humdingers.save.0")));
    const link = settings.getByRole("link", { name: "Open Humdingers" });
    assert.equal(await link.getAttribute("href"), "/play/humdingers");
    const icon = settings.getByRole("link", { name: "Add app icon" });
    const installer = await ctx.newPage();
    if (mobile) await installer.addInitScript(() => Object.defineProperty(navigator, "standalone", {value:true}));
    await installer.goto(new URL(await icon.getAttribute("href"), url).href);
    // Plain browser shortcuts should save the game URL, never the guide.
    assert.equal(installer.url(), url);
    assert.equal(await installer.locator('link[rel="manifest"]').getAttribute("href"), "/play/humdingers.webmanifest");
    const manifest = await installer.evaluate(async () => (await fetch(document.querySelector('link[rel="manifest"]').href)).json());
    const start = new URL(manifest.start_url, url);
    assert.equal(start.pathname, "/play/humdingers");
    assert.equal(manifest.id, "/play/humdingers");
    const cdp = await ctx.newCDPSession(installer);
    assert.deepEqual((await cdp.send("Page.getAppManifest")).errors, []);
    assert.deepEqual((await cdp.send("Page.getInstallabilityErrors")).installabilityErrors, []);
    await cdp.detach();
    assert.match(await installer.locator("#steps").innerText(), name === "phone" ? /drag it onto your home screen/ :
      name === "tablet" ? /Safari/ : /desktop/);
    assert(await installer.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.HUM_ICON_SHOTS) await installer.screenshot({path: process.env.HUM_ICON_SHOTS + "/" + name + ".png", fullPage:true});
    await installer.evaluate(() => {
      const e = new Event("beforeinstallprompt", {cancelable:true});
      e.prompt = async () => { window.prompted = true; };
      e.userChoice = Promise.resolve({outcome:"dismissed"});
      window.dispatchEvent(e);
    });
    await installer.getByRole("button", {name:"Install Humdingers"}).click({timeout:3000});
    assert(await installer.evaluate(() => window.prompted));
    await installer.getByText(/still add a shortcut/).waitFor({timeout:3000});
    await installer.close();
    // First launch from Settings must also work offline without visiting the game first.
    await ctx.setOffline(true);
    await link.click({ timeout: 5000 });
    await settings.waitForFunction(() => document.querySelector("iframe")?.contentWindow.G?.booted, null, {timeout:15000});
    const offline = settings;
    assert.equal(await offline.evaluate(() => {
      const G = document.querySelector("iframe").contentWindow.G;
      G.state.offlineCheck = 42;
      return G.save.write(1);
    }), true);
    await offline.waitForTimeout(2100);
    await offline.close();
    const app = await ctx.newPage();
    await app.goto(new URL("/app?source=pwa", url).href);
    await app.getByRole("link", {name:"Open Humdingers offline"}).click({timeout:5000});
    await app.waitForFunction(() => document.querySelector("iframe")?.contentWindow.G?.booted, null, {timeout:15000});
    await app.close();
    const resumed = await open(start.href);
    assert.equal(await resumed.evaluate(() => {
      const G = document.querySelector("iframe").contentWindow.G;
      return G.save.read(1) && G.state.offlineCheck;
    }), 42);
    await ctx.setOffline(false);
    await resumed.waitForFunction(() => !localStorage.getItem("humdingers.player.user_1:pending"), null, {timeout:15000});
    assert(calls.some(c => c.path.endsWith("/saves/1") && JSON.parse(c.data.data).state.offlineCheck === 42));
    assert(calls.some(c => c.path.includes("/tapes/") && c.data.enc === "gzip-b64"));
    assert(calls.some(c => c.data.type === "active" && c.data.seconds >= 1));
    const ids = calls.filter(c => c.data.reportId).map(c => c.data.reportId);
    assert.equal(new Set(ids).size, ids.length);
    await resumed.goto(start.href);
    await resumed.waitForFunction(() => document.querySelector("iframe")?.contentWindow.G?.booted);
    if (name === "phone") {
      await resumed.frameLocator('iframe[title="Humdingers"]').locator("#b-turn").tap({timeout:5000});
      await resumed.waitForFunction(() => document.fullscreenElement && document.querySelector("iframe").contentWindow.G.touch.turned, null, {timeout:5000});
    }
    assert.equal(await resumed.getByRole("button", {name: /play offline|download humdingers/i}).count(), 0);
    await resumed.goto(settingsUrl);
    await resumed.getByText(/Offline ready/).waitFor({timeout:5000});
    await resumed.getByText("Remove download and keep saves").click();
    await resumed.getByRole("button", { name: /Download Humdingers/ }).waitFor({timeout:5000});
    assert(await resumed.evaluate(() => !!localStorage.getItem("humdingers.save.1")));
    await resumed.goto(start.href);
    await resumed.getByRole("heading", {name:"Set up offline play"}).waitFor({timeout:5000});
    assert.equal(await resumed.locator("iframe").count(), 0);
    await resumed.getByRole("button", {name:/Download Humdingers/}).waitFor({timeout:5000});
    console.log(name, "Settings download, app icon, offline launches, restore, reconnect, game controls and removal passed");
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
