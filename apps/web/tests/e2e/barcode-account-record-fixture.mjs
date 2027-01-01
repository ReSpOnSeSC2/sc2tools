import { bundleBarcodeFixture, fixtureShell, serveFixtureAsset } from "./barcode-fixture-bundle.mjs";

const ORIGIN = "https://barcode-account-record-fixture.local";
/** The opponent every specimen is asked for. Every name and number here is made up. */
export const OPPONENT = "2-S2-1-7700001";
export const FACED = "2-S2-1-7700002";
const RECORD_PATH = `/v1/opponents/${OPPONENT}/account-record`;
const COMPONENTS = [
  "components/analyzer/opponents/OpponentAccountEvidence.tsx",
  "components/analyzer/opponents/AccountLabelChip.tsx",
  "components/ui/Card.tsx",
  "components/ui/Badge.tsx",
];
const LONG_NAME = "Wolfeschlegelsteinhausenbergerdorffvoralternwarengewissenhaftschaferswessen";

const character = (name, extra = {}) => ({ name, region: "EU", race: "Zerg", games: 412, rating: null, ratingMax: 5120, leagueMax: 5, ...extra });
const seen = (name, games, lastSeen) => ({ name, games, lastSeen });
const ready = (extra = {}) => ({
  status: "ready", checkedAt: "2026-12-30T09:15:00.000Z", partial: false, label: null, pro: null, currentName: null,
  account: { kind: "none", name: null }, charactersListed: true, characters: [], unnamedCharacters: 0,
  seenNames: [], seenNamesIncomplete: false, ...extra,
});

/** One answer of the account-record route per specimen, in the API's exact shape. */
const RECORDS = {
  full: ready({
    label: { name: "DemoNimbus", source: "pro" }, pro: "DemoNimbus", currentName: "NimbusLadder",
    account: { kind: "readable", name: "NimbusAccount" },
    characters: [
      character("NimbusMain", { pulseId: FACED, yourGames: 7, rating: 5033 }),
      character("NimbusKorea", { region: "KR", race: "Protoss", games: 96, ratingMax: 4480 }),
      character("NimbusOff", { region: "NA", race: null, games: null, ratingMax: null }),
    ],
    unnamedCharacters: 2,
    seenNames: [seen("OldNimbus", 4, "2026-11-02T18:00:00.000Z"), seen("Nimbus", 1, "2025-03-14T10:00:00.000Z")],
    seenNamesIncomplete: true,
  }),
  long: ready({
    label: { name: LONG_NAME, source: "pro" }, pro: LONG_NAME, currentName: LONG_NAME, account: { kind: "readable", name: LONG_NAME },
    characters: [character(LONG_NAME, { pulseId: FACED, yourGames: 1204, rating: 6990, games: 9_876_543 }), character("\u0645\u062b\u0627\u0644\u0644\u0627\u0639\u0628")],
    seenNames: [seen(LONG_NAME, 1, "2026-01-01T00:00:00.000Z")],
  }),
  partial: ready({
    partial: true, label: { name: "OldNimbus", source: "seen_name" }, charactersListed: false,
    seenNames: [seen("OldNimbus", 4, "2026-11-02T18:00:00.000Z")],
  }),
  waiting: ready({ partial: true, charactersListed: false }),
  barcodeAccount: ready({ account: { kind: "barcode", name: null }, unnamedCharacters: 3 }),
  rarelyPlayed: ready({ account: { kind: "barcode", name: null }, characters: [character("NimbusOff", { region: "NA", games: 12 })] }),
  unlisted: ready({ charactersListed: false }),
  hidden: ready({
    label: { name: "OldNimbus", source: "seen_name" }, account: { kind: "hidden", name: null }, charactersListed: false,
    seenNames: [seen("OldNimbus", 2, "2026-10-09T08:00:00.000Z")],
  }),
  hiddenNameless: ready({ account: { kind: "hidden", name: null }, charactersListed: false }),
  alone: ready({ label: { name: "SoloAccount", source: "account" }, account: { kind: "readable", name: "SoloAccount" } }),
  unknown: {
    status: "unknown_character", label: { name: "OldNimbus", source: "seen_name" },
    seenNames: [seen("OldNimbus", 3, "2026-09-21T12:00:00.000Z")], seenNamesIncomplete: false,
  },
  unavailable: { status: "unavailable", label: null, seenNames: [], seenNamesIncomplete: false },
  unsupported: { status: "unsupported" },
  withheld: { status: "withheld" },
  notBarcode: { status: "not_barcode" },
  // Not the route's shape: the card must say that there is nothing rather than guess.
  malformed: ready({ account: { kind: "readable", name: "NimbusAccount#1234" } }),
};

/** One chip per source, the last with a name too long for a list row. */
export const LABELS = [
  { name: "DemoNimbus", source: "pro" },
  { name: "NimbusLadder", source: "current_name" },
  { name: "NimbusMain", source: "character" },
  { name: "OldNimbus", source: "seen_name" },
  { name: "NimbusAccount", source: "account" },
  { name: LONG_NAME, source: "account" },
];

const SOURCE = `
import{createRoot}from'react-dom/client';import{SWRConfig}from'swr';
import{OpponentAccountEvidence}from'@/components/analyzer/opponents/OpponentAccountEvidence';
import{AccountLabelChip}from'@/components/analyzer/opponents/AccountLabelChip';
const labels=${JSON.stringify(LABELS)};
createRoot(document.getElementById('root')).render(
  <SWRConfig value={{provider:()=>new Map(),dedupingInterval:0,revalidateOnFocus:false,revalidateOnReconnect:false,shouldRetryOnError:false}}>
    <main className="mx-auto min-w-0 max-w-7xl space-y-6 p-4">
      <h1 className="text-h2 font-semibold text-text">Opponent dossier</h1>
      <OpponentAccountEvidence pulseId="${OPPONENT}" name="IIIIIIIIIIII"/>
      <section aria-label="Opponents list chips" className="min-w-0 space-y-2">
        <h2 className="text-h3 font-semibold text-text">Opponents list</h2>
        <ul className="min-w-0 space-y-2">{labels.map((label,index)=>(
          <li key={index} data-chip-row className="flex min-w-0 max-w-sm items-center gap-2 rounded-md border border-border p-2">
            <span className="min-w-0 truncate font-mono text-caption text-text">IIIIIIIIIIII</span>
            <AccountLabelChip label={label}/>
          </li>))}
        </ul>
      </section>
    </main>
  </SWRConfig>
);
`;

/** The card has no Help link. This stand-in fails the page if one is ever mounted. */
const ADAPTERS = {
  "@/components/help/LazyHelpLink": "export function LazyHelpLink(){throw new Error('The account record card unexpectedly mounted Help UI')}",
};

let assets;
const fixtureAssets = () => (assets ??= bundleBarcodeFixture({ origin: ORIGIN, source: SOURCE, components: COMPONENTS, adapters: ADAPTERS }));

/**
 * The real card and chip, with the real API hook and SWR, on synthetic
 * sign-in and an intercepted route. Nothing leaves the page: any request
 * to another origin is aborted and recorded.
 *
 * Example: `const fixture = await openBarcodeAccountRecordFixture(page, { theme: "dark" });
 * await fixture.showState("full");`
 *
 * @param {import('@playwright/test').Page} page
 * @param {{theme?: 'light'|'dark'}} [options]
 */
export async function openBarcodeAccountRecordFixture(page, { theme = "light" } = {}) {
  const bundle = await fixtureAssets();
  const errors = [], recordRequests = [], unexpectedRequests = [];
  let current = "full", held = Promise.resolve(), answerRecord = () => {};
  page.on("pageerror", error => errors.push(error.message));
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    const entry = `${request.method()} ${url.origin}${url.pathname}`;
    if (url.origin !== ORIGIN || request.method() !== "GET") {
      unexpectedRequests.push(entry); return route.abort();
    }
    if (await serveFixtureAsset(route, url, bundle)) return;
    if (url.pathname === "/dossier") return route.fulfill({ contentType: "text/html; charset=utf-8", body: fixtureShell(theme, "Account record layout proof") });
    if (url.pathname === RECORD_PATH) {
      recordRequests.push({ state: current, authorization: request.headers().authorization ?? "" });
      await held;
      if (current === "refused") return route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
      return route.fulfill({ json: RECORDS[current], headers: { "cache-control": "private, no-store" } });
    }
    unexpectedRequests.push(entry); return route.fulfill({ status: 404, body: "Unknown fixture resource" });
  });
  /**
   * Load a fresh page whose record request is answered with this specimen.
   * With `hold` the answer waits until `answerRecord()`, so the card can be
   * looked at before it arrives.
   */
  const showState = async (state, { hold = false } = {}) => {
    if (state !== "refused" && !Object.hasOwn(RECORDS, state)) throw new Error(`Unknown account record specimen ${state}`);
    current = state;
    held = hold ? new Promise(resolve => { answerRecord = resolve; }) : Promise.resolve();
    const answered = hold ? null : page.waitForResponse(response => new URL(response.url()).pathname === RECORD_PATH);
    await page.goto(`${ORIGIN}/dossier?state=${encodeURIComponent(state)}`);
    await answered;
    await page.getByRole("region", { name: "Opponents list chips", exact: true }).waitFor();
    await page.evaluate(async () => { await document.fonts.ready; });
  };
  return { errors, recordRequests, unexpectedRequests, showState, answerRecord: () => answerRecord() };
}
