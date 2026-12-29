import { build } from "esbuild";
import { writeFile } from "node:fs/promises";

// A static fallback with no account HTML, Next runtime, auth SDK or CDN assets.
const output = await build({
  entryPoints: ["lib/humdingers/offline.ts"], bundle: true, write: false,
  target: "es2020", minify: true, define: { "process.env.NEXT_PUBLIC_API_BASE": '""' },
});
await writeFile("public/play/offline.html", `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">
<title>Humdingers</title><link rel="manifest" href="/play/humdingers.webmanifest">
<style>
body{margin:0;background:#0d0a18;color:#fff3d6;font:14px system-ui}
iframe{display:block;width:100%;height:100vh;height:100dvh;border:0}
iframe[hidden],[hidden]{display:none}
aside{position:fixed;top:max(6px,env(safe-area-inset-top));right:max(6px,env(safe-area-inset-right));max-width:80%;padding:8px 12px;border-radius:12px;background:#2a2350;color:#fff3d6}
a{color:#9fffd6}
button{cursor:pointer;background:none;color:inherit;border:0;font-size:16px;padding:6px}
</style></head><body>
<aside><span role="status">Open Humdingers online to download the game.</span>
<a href="/play/humdingers">Open online</a> <button aria-label="Dismiss">×</button></aside>
<script>${output.outputFiles[0].text.replace(/<\\\/script/gi, "<\\\\/script")}</script></body></html>`);
