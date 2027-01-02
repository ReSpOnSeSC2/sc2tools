import { bundleBarcodeFixture, fixtureShell, serveFixtureAsset } from "./barcode-fixture-bundle.mjs";

const ORIGIN = "https://barcode-live-rematch-fixture.local";
const REMATCH_PATH = "/v1/opponents/live-rematch";
/** The live game the hint is asked about. Every name and number here is made up. */
const GAME_KEY = "FixtureOwner|IIIIIIIIIIII|1798653600000";
/** The player's own dossier id for the opponent of the game before. */
export const PREVIOUS = "2-S2-1-7700002";
const COMPONENTS = [
  "components/scouting/ScoutingBriefCard.tsx",
  "components/scouting/LiveRematchHint.tsx",
  "components/scouting/LiveFingerprintHint.tsx",
  "components/scouting/ScoutingFacts.tsx",
  "components/scouting/ForecastStats.tsx",
  "components/scouting/ScoutingNotePopover.tsx",
  "components/ui/Button.tsx",
  "components/ui/Toggle.tsx",
];

/** One answer of the live-rematch route per specimen, in the API's exact shape. */
const ANSWERS = {
  possible: { status: "possible", gameKey: GAME_KEY, minutesAgo: 2, pulseId: PREVIOUS },
  justNow: { status: "possible", gameKey: GAME_KEY, minutesAgo: 0 },
  none: { status: "none", gameKey: GAME_KEY },
  pending: { status: "pending", gameKey: GAME_KEY },
  // An answer about another game, and one outside the route's range: neither says anything about this game.
  foreign: { status: "possible", gameKey: "FixtureOwner|IIIIIIIIIIII|1798650000000", minutesAgo: 1, pulseId: PREVIOUS },
  malformed: { status: "possible", gameKey: GAME_KEY, minutesAgo: 9, pulseId: PREVIOUS },
};

const SOURCE = `
import{createRoot}from'react-dom/client';import{SWRConfig}from'swr';
import{ScoutingBriefCard}from'@/components/scouting/ScoutingBriefCard';
const query=new URLSearchParams(location.search);
const live={type:'liveGameState',phase:query.get('phase')||'match_loading',gameKey:${JSON.stringify(GAME_KEY)},capturedAt:1798653695,displayTime:95,
  isReplay:false,synthetic:false,user:{name:'FixtureOwner',race:'Protoss'},opponent:{name:'IIIIIIIIIIII',race:'Zerg'},
  players:[{name:'FixtureOwner',type:'user',race:'Prot',result:'Undecided'},{name:'IIIIIIIIIIII',type:'user',race:'Zerg',result:'Undecided'}]};
createRoot(document.getElementById('root')).render(
  <SWRConfig value={{provider:()=>new Map(),dedupingInterval:0,revalidateOnFocus:false,revalidateOnReconnect:false,shouldRetryOnError:false}}>
    <main className="mx-auto min-w-0 max-w-3xl space-y-6 p-4">
      <h1 className="text-h2 font-semibold text-text">Today</h1>
      <ScoutingBriefCard live={live} large={query.get('large')==='1'}/>
      <p data-after-brief className="text-caption text-text-muted">What follows the brief.</p>
    </main>
  </SWRConfig>
);
`;

let assets;
const fixtureAssets = () => (assets ??= bundleBarcodeFixture({ origin: ORIGIN, source: SOURCE, components: COMPONENTS }));

/**
 * The real live brief card with the real rematch hint, API hook and SWR, on
 * synthetic sign-in and an intercepted route. Nothing leaves the page: any
 * request to another origin is aborted and recorded.
 *
 * Example: `const fixture = await openBarcodeLiveRematchFixture(page, { theme: "dark" });
 * await fixture.showState("possible", { phase: "match_in_progress" });`
 *
 * @param {import('@playwright/test').Page} page
 * @param {{theme?: 'light'|'dark'}} [options]
 */
export async function openBarcodeLiveRematchFixture(page, { theme = "light" } = {}) {
  const bundle = await fixtureAssets();
  const errors = [], rematchRequests = [], unexpectedRequests = [];
  let current = "possible", held = Promise.resolve(), answerRematch = () => {};
  page.on("pageerror", error => errors.push(error.message));
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    const entry = `${request.method()} ${url.origin}${url.pathname}`;
    if (url.origin !== ORIGIN || request.method() !== "GET") {
      unexpectedRequests.push(entry); return route.abort();
    }
    if (await serveFixtureAsset(route, url, bundle)) return;
    if (url.pathname === "/today") return route.fulfill({ contentType: "text/html; charset=utf-8", body: fixtureShell(theme, "Live rematch hint layout proof") });
    if (url.pathname === REMATCH_PATH) {
      rematchRequests.push({ state: current, query: url.search, authorization: request.headers().authorization ?? "" });
      await held;
      if (current === "refused") return route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
      return route.fulfill({ json: ANSWERS[current], headers: { "cache-control": "private, no-store" } });
    }
    unexpectedRequests.push(entry); return route.fulfill({ status: 404, body: "Unknown fixture resource" });
  });
  /**
   * Load a fresh page whose rematch request is answered with this specimen.
   * With `hold` the answer waits until `answerRematch()`, so the brief can be
   * looked at before it arrives.
   * @param {string} state
   * @param {{phase?: 'match_loading'|'match_started'|'match_in_progress', large?: boolean, hold?: boolean}} [view]
   */
  const showState = async (state, { phase = "match_loading", large = false, hold = false } = {}) => {
    if (state !== "refused" && !Object.hasOwn(ANSWERS, state)) throw new Error(`Unknown rematch specimen ${state}`);
    current = state;
    held = hold ? new Promise(resolve => { answerRematch = resolve; }) : Promise.resolve();
    const answered = hold ? null : page.waitForResponse(response => new URL(response.url()).pathname === REMATCH_PATH);
    await page.goto(`${ORIGIN}/today?state=${encodeURIComponent(state)}&phase=${phase}&large=${large ? "1" : "0"}`);
    await answered;
    await page.getByRole("region", { name: "Live scouting", exact: true }).waitFor();
    await page.evaluate(async () => { await document.fonts.ready; });
  };
  return { errors, rematchRequests, unexpectedRequests, showState, answerRematch: () => answerRematch() };
}
