"use strict";

// Combine a local replay cohort with separately extracted tournament packs.
// A name match outside the public character links is a diagnostic only.
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { parseArgs } = require("node:util");
const { linkPublicRoster } = require("./link_public_roster.cjs");
const { evaluateAliases } = require("./evaluate_aliases.cjs");
const directory = require("../../apps/api/data/player-channel-pulse-seeds.json").entries;
const hash = input => createHash("sha256").update(input).digest("hex");

function unverifiedNames(events, roster, entries = directory) {
  const names = new Map(), appearances = new Map();
  const verified = new Set(roster.map(r => hash(r.toonHandle)));
  const observe = (map, id, value) => map.set(id, map.has(id) && map.get(id) !== value ? null : value);
  for (const entry of entries) {
    if (entry.displayName && entry.proId) observe(names, hash(entry.displayName), hash("sc2pulse:pro:" + entry.proId));
  }
  for (const event of events) {
    if (event.source !== "public_sc2_replays" || !event.rows?.length) throw new Error("Invalid event");
    for (const { label, barcode, nameHash } of event.rows) {
      if (!verified.has(label)) observe(appearances, "background:" + label, barcode ? null : names.get(nameHash) || null);
    }
  }
  return new Map([...appearances].filter(([, value]) => value));
}

function combine(roster, ladder, index, events, options) {
  if (!events.every(e => e.source === "public_sc2_replays" && e.rows?.length)) throw new Error("Invalid event");
  const extra = events.flatMap(event => event.rows);
  const observations = extra.map(({ replayHash, label, race, timestamp, barcode }) =>
    ({ replayHash, label, race, timestamp, isBarcode: barcode, inCorpus: true }));
  return linkPublicRoster(roster,
    { ...ladder, rows: [...ladder.rows, ...extra] }, [...index, ...observations], options);
}

function evaluatePublic(roster, ladder, index, events, options) {
  const eventNames = unverifiedNames(events, roster);
  const { corpus, manifest, summary } = combine(roster, ladder, index, events, options);
  return { summary, ...evaluateAliases(corpus, manifest, { ...options, eventNames }) };
}

if (require.main === module) {
  try {
    const { positionals, values } = parseArgs({ options: {
      "mask-named": { type: "boolean" }, "allow-same-account": { type: "boolean" },
      split: { type: "string" }, "target-games": { type: "string" },
    }, allowPositionals: true });
    if (positionals.length < 4) throw new Error("Missing inputs");
    const [roster, ladder, index, ...events] = positionals.map(f => JSON.parse(fs.readFileSync(f, "utf8")));
    const report = evaluatePublic(roster, ladder, index, events, {
      maskNamed: !!values["mask-named"], allowSameAccount: !!values["allow-same-account"],
      split: values.split, targetGames: Number(values["target-games"] ?? 1),
    });
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!Object.values(report.results).some(r => r.queries)) process.exitCode = 1;
  } catch {
    process.stderr.write("Provide a roster, replay corpus, matching index and public tournament extracts with eligible links.\n");
    process.exitCode = 1;
  }
}

module.exports = { unverifiedNames, evaluatePublic, combine };
