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
    import {DownloadGame} from './components/humdingers/DownloadGame';
    import {HumdingersHost} from './components/humdingers/HumdingersHost';
    import {HumdingersSync} from './components/humdingers/HumdingersSync';
    createRoot(document.getElementById('root')).render(location.pathname === "/settings" ? <DownloadGame /> : location.search ? <HumdingersSync bridge /> : <HumdingersHost />);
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
  if (/^\/play\/[a-z0-9-]+\.(js|html|png|webmanifest)$/.test(path)) {
    res.setHeader("Content-Type", path.endsWith(".js") ? "application/javascript" : "text/html");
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
      viewport: { width, height } });
    async function open() {
      const page = await ctx.newPage();
      page.on("pageerror", err => console.error(err));
      await page.goto(url);
      await page.waitForFunction(() => document.querySelector("iframe")?.contentWindow.G?.booted, null, {timeout: 15000});
      return page;
    }
    if (name === "phone") await ctx.addInitScript(() => localStorage.setItem("humdingers.touch.play", "controller"));
    const settings = await ctx.newPage();
    settings.on("pageerror", err => console.error(err));
    const settingsUrl = new URL("/settings?tab=account#humdingers", url).href;
    await settings.goto(settingsUrl);
    const download = settings.getByRole("button", { name: /Download Humdingers/ });
    if (mobile) await download.tap({ timeout: 8000 });
    else await download.click({ timeout: 8000 });
    await settings.getByText("Offline ready", { exact: true }).waitFor({timeout:10000});
    assert(await settings.evaluate(() => !!localStorage.getItem("humdingers.save.0")));
    const link = settings.getByRole("link", { name: "Open Humdingers" });
    assert.equal(await link.getAttribute("href"), "/play/humdingers");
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
    const resumed = await open();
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
    await resumed.goto(url);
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
    console.log(name, "Settings download, first launch offline, restore, reconnect, game controls and removal passed");
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
