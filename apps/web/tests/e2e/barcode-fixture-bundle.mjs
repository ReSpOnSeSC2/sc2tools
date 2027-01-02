import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import path from "node:path";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import loadConfig from "tailwindcss/loadConfig.js";

/** Stand-ins for what only the Next.js runtime and a real session can supply. */
const ADAPTERS = {
  "next/link": "import React from'react';export default function Link({href,prefetch,children,...props}){return <a href={href} {...props}>{children}</a>}",
  "next/image": "import React from'react';export default function Image({src,alt,width,height,priority,...props}){return <img src={src} alt={alt} width={width} height={height} {...props}/>}",
  "@clerk/nextjs": "const auth={isLoaded:true,isSignedIn:true,userId:'fixture-owner',sessionId:'fixture-session',getToken:async()=>'fixture-token'};export const useAuth=()=>auth;",
};
const RACE_ICON_RE = /^\/icons\/sc2\/races\/(?:protoss|random|terran|zerg)\.svg$/;
const FONTS = [
  ["BarcodeHanken", "hanken-grotesk-latin.woff2", "100 900"],
  ["BarcodeBricolage", "bricolage-grotesque-latin.woff2", "600 800"],
  ["BarcodeFraunces", "fraunces-latin-normal.woff2", "400 700"],
];

/**
 * Bundle real components into one page script with the app's own Tailwind
 * build and fonts. The page shows them on their own, with no server behind
 * it. Playwright's shared setup still starts the built site first.
 *
 * Tailwind scans every project file that ends up in the bundle, so the
 * page gets the classes production would give the same components.
 *
 * Example: `const assets = await bundleBarcodeFixture({ origin, source });`
 *
 * @param {{origin: string, source: string, components?: string[], adapters?: Record<string, string>}} options
 *   `source`: the tsx entry; `components`: more files for Tailwind to scan;
 *   `adapters`: extra module stand-ins, by import path
 * @returns {Promise<{script: string, css: string, fonts: Map<string, Buffer>}>}
 */
export async function bundleBarcodeFixture({ origin, source, components = [], adapters = {} }) {
  const cwd = process.cwd(), standIns = { ...ADAPTERS, ...adapters };
  const result = await build({
    stdin: { contents: source, loader: "tsx", resolveDir: cwd },
    bundle: true, write: false, minify: true, metafile: true, format: "iife", platform: "browser",
    jsx: "automatic", tsconfig: "tsconfig.json",
    define: { "process.env": "{}", "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_API_BASE": JSON.stringify(origin) },
    plugins: [{ name: "barcode-fixture-boundaries", setup(builder) {
      builder.onResolve({ filter: /.*/ }, args => (Object.hasOwn(standIns, args.path) ? { path: args.path, namespace: "barcode-fixture" } : undefined));
      builder.onLoad({ filter: /.*/, namespace: "barcode-fixture" }, args => ({ contents: standIns[args.path], loader: "tsx", resolveDir: cwd }));
    } }],
  });
  const config = loadConfig(path.join(cwd, "tailwind.config.ts")), globals = path.join(cwd, "app/globals.css");
  const bundled = Object.keys(result.metafile.inputs).filter(file => /^(?:app|components|lib)\//.test(file));
  const css = await postcss([tailwindcss({ ...config, content: [
    { raw: source, extension: "tsx" }, ...[...new Set([...components, ...bundled])].map(file => path.join(cwd, file)),
  ] })]).process(await readFile(globals, "utf8"), { from: globals });
  const fonts = new Map(await Promise.all(FONTS.map(async ([, file]) => [file, await readFile(path.join(cwd, "app/fonts", file))])));
  const fontCss = FONTS.map(([family, file, weight]) => `@font-face{font-family:${family};src:url('/fonts/${file}') format('woff2');font-weight:${weight};font-style:normal;font-display:swap;}`).join("\n")
    + ":root{--font-sans:BarcodeHanken;--font-display:BarcodeBricolage;--font-serif:BarcodeFraunces;}";
  return { script: result.outputFiles[0].text, css: css.css + fontCss, fonts };
}

/**
 * The page shell every barcode fixture loads its bundle into.
 *
 * Example: `fixtureShell("dark", "Account record layout proof")`.
 *
 * @param {'light'|'dark'} theme
 * @param {string} title
 */
export function fixtureShell(theme, title) {
  return `<!doctype html><html lang="en" data-theme="${theme}" data-theme-mode="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>`;
}

/**
 * Answer a request for the bundle's own script, stylesheet or fonts, or
 * for one of the app's race icons. Returns false when the request is for
 * something else.
 *
 * Example: `if (await serveFixtureAsset(route, url, assets)) return;`
 *
 * @param {import('@playwright/test').Route} route
 * @param {URL} url
 * @param {{script: string, css: string, fonts: Map<string, Buffer>}} assets
 * @returns {Promise<boolean>}
 */
export async function serveFixtureAsset(route, url, assets) {
  if (url.pathname === "/fixture.js") await route.fulfill({ contentType: "text/javascript; charset=utf-8", body: assets.script });
  else if (url.pathname === "/fixture.css") await route.fulfill({ contentType: "text/css; charset=utf-8", body: assets.css });
  else if (url.pathname.startsWith("/fonts/") && assets.fonts.has(url.pathname.slice(7))) {
    await route.fulfill({ contentType: "font/woff2", body: assets.fonts.get(url.pathname.slice(7)) });
  } else if (RACE_ICON_RE.test(url.pathname)) {
    await route.fulfill({ contentType: "image/svg+xml", body: await readFile(path.join(process.cwd(), "public", url.pathname)) });
  } else return false;
  return true;
}
