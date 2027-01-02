import { bundleBarcodeFixture, fixtureShell, serveFixtureAsset } from "./barcode-fixture-bundle.mjs";

const ORIGIN = "https://barcode-opponent-list-fixture.local";
const LABELS_PATH = "/v1/opponents/account-labels";
const LONG_NAME = "Wolfeschlegelsteinhausenbergerdorffvoralternwarengewissenhaftschaferswessen";

/** One opponent row as the list API sends it. Every name, handle and number here is made up. */
const opponent = (pulseId, characterId, name, day, extra = {}) => ({
  pulseId, pulseCharacterId: characterId, toonHandle: pulseId, name, race: "Zerg", wins: day + 1, losses: 2, games: day + 3,
  winRate: (day + 1) / (day + 3), mmr: 4200 + day * 37, lastPlayed: `2026-12-${10 + day}T18:00:00.000Z`, ...extra,
});

/** The rows of the list, by what each one proves. */
export const ROW = {
  pro: opponent("2-S2-1-7700011", "101", "IIIIIIIIIIII", 9),
  long: opponent("2-S2-1-7700012", "102", "lIlIlIlIlIlI", 8, { race: "Terran" }),
  // Two barcode characters SC2Pulse puts on one account: one grouped row with two rows under it.
  twinA: opponent("2-S2-1-7700013", "103", "IlIlIlIlIlIl", 7, { race: "Protoss" }),
  twinB: opponent("2-S2-1-7700014", "104", "llIIllIIllII", 6, { race: "Protoss" }),
  // Already named, so an account label in the answer must not show beside it.
  revealed: opponent("2-S2-1-7700015", "105", "IIIIllllIIII", 5, { revealedName: "DemoNimbus" }),
  confirmed: opponent("2-S2-1-7700016", "106", "lllllIIIII", 4, { globalIdentity: { groupKey: "player:sample", displayName: "SampleQuill", revision: 1, target: { key: "pulse:106" } } }),
  readable: opponent("2-S2-1-7700017", "107", "SampleHeron", 3),
  unlabelled: opponent("2-S2-1-7700018", "108", "IIllIIllIIll", 2),
};
const LINKS = Object.fromEntries(["103", "104"].map(id => [id, { accountId: "same", proId: null, proNickname: null }]));
const LABELS = {
  [ROW.pro.pulseId]: { name: "DemoNimbus", source: "pro" },
  [ROW.long.pulseId]: { name: LONG_NAME, source: "account" },
  // The longest label there is for a name of 12 letters, the most a name can have. It stands in the narrowest cards too.
  [ROW.twinA.pulseId]: { name: "SampleWalker", source: "character" },
  [ROW.twinB.pulseId]: { name: "OldQuill", source: "seen_name" },
  [ROW.revealed.pulseId]: { name: "NeverShown", source: "pro" },
  [ROW.confirmed.pulseId]: { name: "NeverShown", source: "account" },
  // The API labels barcode rows only. A label for a readable row must never show.
  [ROW.readable.pulseId]: { name: "NeverShown", source: "account" },
};
/** The labels answer per specimen. `readable` lists no barcode row, so it must not be asked for at all. */
const ANSWERS = { labelled: { labels: LABELS, partial: false }, unlabelled: { labels: {}, partial: false }, readable: null };

const SOURCE = `
import{useState}from'react';import{createRoot}from'react-dom/client';import{SWRConfig}from'swr';
import{MmrImpactLeaders}from'@/components/analyzer/OpponentMmrImpact';
import{OpponentHistory}from'@/components/analyzer/opponents/OpponentHistory';
import{RivalriesStrip}from'@/components/analyzer/opponents/RivalriesStrip';
import{RivalStar}from'@/components/analyzer/opponents/RivalStar';
import{StarredRivalCards}from'@/components/analyzer/opponents/StarredRivalCards';
import{useOpponentAccountLabels}from'@/lib/useOpponentAccountLabels';
import{groupOpponentsByPlayer}from'@/lib/opponentGroups';
import{opponentColumns}from'@/lib/opponentPresentation';
const rows=${JSON.stringify(Object.values(ROW))},links=${JSON.stringify(LINKS)};
const query=new URLSearchParams(location.search),readableOnly=query.get('state')==='readable';
const all=groupOpponentsByPlayer(readableOnly?rows.filter(row=>row.name==='${ROW.readable.name}'):rows,links,true),none=[];
const open=new Set(all.filter(item=>item.groupSize>1).map(item=>item.pulseId));
const sort={sortBy:'lastPlayed',sortDir:'desc',setSort(){},setSortExplicit(){},sortRows:list=>list};
const nothing=()=>undefined,star=row=><RivalStar name={row.name} starred={false} onToggle={nothing}/>;
const leader=(pulseId,netMmr,pairs)=>{const row=readableOnly?all[0]:all.find(item=>item.pulseId===pulseId);return row&&{...row,netMmr,pairs}};
const LEADERS={'both leaders':['${ROW.long.pulseId}','${ROW.revealed.pulseId}'],'other leaders':['${ROW.twinA.pulseId}','${ROW.confirmed.pulseId}']};
/** The page's own places for a name, all on one answer, as the Opponents page has it. */
function Opponents(){
  // First nothing is in, then the first page of the list, then the rest of the history and the MMR answer, whatever that is.
  const[loaded,setLoaded]=useState(query.get('loaded')||'both leaders');
  window.load=setLoaded;
  const complete=loaded!=='nothing'&&loaded!=='first page',items=loaded==='nothing'?none:all;
  const labels=useOpponentAccountLabels(items,1);
  return(
    <main className="mx-auto min-w-0 max-w-7xl space-y-4 p-4">
      <h1 className="text-h2 font-semibold text-text">Opponents</h1>
      <RivalriesStrip rows={items} onOpen={()=>true} labels={labels} incomplete={!complete} recentAvailable={complete}/>
      <MmrImpactLeaders mostWon={loaded==='no leaders'?null:leader((LEADERS[loaded]||LEADERS['both leaders'])[0],1240,112)} mostLost={LEADERS[loaded]?leader(LEADERS[loaded][1],-51,3):null}
        loading={!complete} unavailable={loaded==='no answer'} incomplete={loaded==='capped'} stillLoading={!complete} labels={labels} onOpen={nothing}/>
      <OpponentHistory items={items} expanded={open} visibleCount={50} onMore={nothing} sort={sort} columns={opponentColumns({},false)}
        onToggle={nothing} onOpen={()=>true} onPrefetch={nothing} channelsFor={nothing} labels={labels} star={star} loading={loaded==='nothing'} busy={false}/>
      <StarredRivalCards rows={items} keyFor={nothing} onOpen={()=>true} star={star} channelsFor={nothing} labels={labels} totalStars={items.length}/>
    </main>
  );
}
createRoot(document.getElementById('root')).render(
  <SWRConfig value={{provider:()=>new Map(),dedupingInterval:0,revalidateOnFocus:false,revalidateOnReconnect:false,shouldRetryOnError:false}}><Opponents/></SWRConfig>
);
`;

let assets;
const fixtureAssets = () => (assets ??= bundleBarcodeFixture({ origin: ORIGIN, source: SOURCE }));

/**
 * The real opponents list (phone cards or the desktop table, by width),
 * the rivalries and MMR leaders above it and the rival cards, with the real
 * labels hook and SWR, on synthetic sign-in and an intercepted route.
 * Nothing leaves the page: any request to another origin is aborted and
 * recorded.
 *
 * Example: `const fixture = await openBarcodeOpponentListFixture(page, { theme: "dark" });
 * await fixture.showState("labelled");`
 *
 * @param {import('@playwright/test').Page} page
 * @param {{theme?: 'light'|'dark'}} [options]
 */
export async function openBarcodeOpponentListFixture(page, { theme = "light" } = {}) {
  const bundle = await fixtureAssets();
  const errors = [], labelRequests = [], unexpectedRequests = [];
  let current = "labelled", held = Promise.resolve(), release = () => {};
  page.on("pageerror", error => errors.push(error.message));
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    const entry = `${request.method()} ${url.origin}${url.pathname}`;
    if (url.origin !== ORIGIN || request.method() !== "GET") {
      unexpectedRequests.push(entry); return route.abort();
    }
    if (await serveFixtureAsset(route, url, bundle)) return;
    if (url.pathname === "/opponents") return route.fulfill({ contentType: "text/html; charset=utf-8", body: fixtureShell(theme, "Opponents list layout proof") });
    if (url.pathname === LABELS_PATH && ANSWERS[current]) {
      labelRequests.push({ state: current, query: url.search, authorization: request.headers().authorization ?? "" });
      await held;
      return route.fulfill({ json: ANSWERS[current], headers: { "cache-control": "private, no-store" } });
    }
    unexpectedRequests.push(entry); return route.fulfill({ status: 404, body: "Unknown fixture resource" });
  });
  /**
   * Load a fresh page whose labels request, if one is due, is answered with
   * this specimen. With `hold` the answer waits until `answerLabels()`, so
   * the list can be looked at before the labels arrive. `loaded` is how much
   * of the list is in: "nothing" or "first page", and `load()` brings more.
   */
  const showState = async (state, { hold = false, loaded = "" } = {}) => {
    if (!Object.hasOwn(ANSWERS, state)) throw new Error(`Unknown opponents list specimen ${state}`);
    current = state;
    held = hold ? new Promise(resolve => { release = resolve; }) : Promise.resolve();
    const empty = loaded === "nothing";
    const answered = ANSWERS[state] && !hold && !empty ? page.waitForResponse(response => new URL(response.url()).pathname === LABELS_PATH) : null;
    await page.goto(`${ORIGIN}/opponents?state=${encodeURIComponent(state)}&loaded=${encodeURIComponent(loaded)}`);
    await answered;
    await page.getByText(empty ? "Waiting for complete history" : ROW.readable.name, { exact: true }).first().waitFor({ timeout: 20_000 });
    await page.evaluate(async () => { await document.fonts.ready; });
  };
  /** Bring in more: "first page", or the whole history with "both leaders", "other leaders", "one leader", "no leaders", "capped" or "no answer" for the MMR leaders. */
  const load = what => page.evaluate(value => window.load(value), what);
  return { errors, labelRequests, unexpectedRequests, showState, load, answerLabels: () => release() };
}
