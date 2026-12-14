"use strict";

// Offline only. Inputs are a public [{ toonHandle, proId, accountHash }] roster,
// a signature corpus, and replay-time observations with label, replayHash,
// timestamp, race, inCorpus and isBarcode. Run in a fresh private directory:
// node tools/identity/link_public_roster.cjs roster.json corpus.json index.json out [--mask-named]
// node tools/identity/evaluate_aliases.cjs out/corpus.json out/manifest.json --split all
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { prepareGroups } = require("./evaluate_corpus.cjs");

const digest = value => createHash("sha256").update(value).digest("hex");
const isDigest = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const perspective = row => row.label + ":" + row.replayHash;

function readRoster(roster) {
  if (!Array.isArray(roster) || !roster.length) throw new Error("Missing public roster");
  const byLabel = new Map(), byAccount = new Map();
  for (const entry of roster) {
    const { toonHandle, proId, accountHash } = entry;
    if (typeof toonHandle !== "string" || toonHandle.length > 80 || !/^[1-9]\d*-S2-[1-9]\d*-[1-9]\d*$/.test(toonHandle)
      || !Number.isSafeInteger(proId) || proId <= 0 || !isDigest(accountHash)) throw new Error("Invalid roster entry");
    const label = digest(toonHandle);
    const player = digest("sc2pulse:pro:" + proId);
    if ((byLabel.has(label) && byLabel.get(label).accountHash !== accountHash)
      || (byAccount.has(accountHash) && byAccount.get(accountHash) !== player)) throw new Error("Conflicting public links");
    byLabel.set(label, { player, accountHash });
    byAccount.set(accountHash, player);
  }
  return byLabel;
}

function observedRows(corpus, index) {
  if (!["public_sc2_replays", "real_sc2_replays", "database_signatures"].includes(corpus?.source)
    || !Array.isArray(corpus.rows) || !Array.isArray(index)) throw new Error("Invalid inputs");
  const observations = new Map();
  for (const observation of index) {
    if (typeof observation?.inCorpus !== "boolean") throw new Error("Missing corpus membership");
    if (!observation.inCorpus) continue;
    if (!isDigest(observation.label) || !isDigest(observation.replayHash)
      || typeof observation.isBarcode !== "boolean") throw new Error("Invalid observation");
    const key = perspective(observation);
    if (observations.has(key)) throw new Error("Duplicate observation");
    observations.set(key, observation);
  }
  // Allowlist each field before writing. Validate the complete signatures
  // against the same schema as the evaluator, excluding extra private fields.
  const rows = corpus.rows.map(row => {
    const { label, replayHash, race, facingRace, durationSec, timestamp, signature } = row;
    const observation = observations.get(perspective(row));
    if (!observation || observation.race !== race || observation.timestamp !== timestamp
      || (row.barcode !== undefined && row.barcode !== observation.isBarcode)) {
      throw new Error("Observation mismatch");
    }
    const result = { label, replayHash, race, facingRace, durationSec, timestamp, signature, barcode: observation.isBarcode };
    if (row.timeline != null) {
      const { validGroupLayout } = require("../../apps/api/src/services/opponentGroupChanges");
      if (!validGroupLayout(row.timeline, 512)) throw new Error("Invalid layout");
      const { activeSeconds, truncated, changes } = row.timeline;
      result.timeline = { activeSeconds, truncated, changes: changes.map(({ slot, atSec, action, types }) =>
        ({ slot, atSec, action, types })) };
    }
    return result;
  });
  const { groups, validRows, invalidSignatures } = prepareGroups(rows, 1);
  if (invalidSignatures || validRows !== observations.size) throw new Error("Corpus or observation coverage mismatch");
  return Array.from(groups.values()).flat().sort((a, b) =>
    b.timestamp - a.timestamp || a.label.localeCompare(b.label) || a.replayHash.localeCompare(b.replayHash));
}

function chooseQuery(characters, maskNamed, allowSameAccount) {
  // A renamed character can supply genuine barcode games only. It must
  // never appear as its own readable reference or as an unrelated profile.
  const named = characters.filter(c => !c.bars.length);
  const eligible = (target, masked) => {
    const games = masked ? target.games : target.bars;
    const races = new Set(games.map(g => g.race));
    const matches = named.filter(c => c !== target && (allowSameAccount || c.accountHash !== target.accountHash));
    if (!matches.some(c => c.games.some(g => races.has(g.race)))) return null;
    return { target, matches, masked };
  };
  const tie = (a, b) => a.label.localeCompare(b.label);
  const real = characters.filter(c => c.bars.length)
    .sort((a, b) => b.bars[0].timestamp - a.bars[0].timestamp || tie(a, b));
  for (const target of real) {
    const query = eligible(target, false);
    if (query) return query;
  }
  // A separate stress test. Use the less observed named character as the
  // query so the larger reference is retained. Never inspect a match score.
  if (maskNamed) {
    for (const target of named.sort((a, b) => a.games.length - b.games.length || tie(a, b))) {
      const query = eligible(target, true);
      if (query) return query;
    }
  }
  return null;
}

function linkPublicRoster(roster, corpus, index, { maskNamed = false, allowSameAccount = false } = {}) {
  const rosterByLabel = readRoster(roster);
  const rows = observedRows(corpus, index);
  const people = new Map();
  for (const row of rows) {
    const ref = rosterByLabel.get(row.label);
    if (!ref) continue;
    if (!people.has(ref.player)) people.set(ref.player, new Map());
    const characters = people.get(ref.player);
    if (!characters.has(row.label)) characters.set(row.label, { ...ref, label: row.label, games: [], bars: [] });
    const c = characters.get(row.label);
    c.games.push(row);
    if (row.barcode) c.bars.push(row);
  }
  const experiment = maskNamed ? "masked_character_challenge"
    : allowSameAccount ? "observed_barcode_distinct_characters" : "observed_barcode_distinct_accounts";
  const links = [], omitted = new Set(), barcodeOnly = new Set();
  let observedQueries = 0, maskedQueries = 0;
  for (const [player, characters] of people) {
    if (characters.size < 2) continue;
    const query = chooseQuery([...characters.values()], maskNamed, maskNamed || allowSameAccount);
    if (!query) continue;
    const { target, matches, masked } = query;
    if (masked) maskedQueries++;
    else {
      observedQueries++;
      barcodeOnly.add(target.label);
    }
    for (const main of matches) {
      links.push({ player, barcode: target.label, known: main.label,
        source: target.accountHash === main.accountHash ? "pulse_account" : "pulse_pro" });
    }
    // Keep any additional characters belonging to a test player out of
    // background folds and out of that player's absent-identity challenge.
    for (const c of characters.values()) {
      if (c !== target && !matches.includes(c)) omitted.add(c.label);
    }
  }
  if (!links.length) throw new Error("No eligible pairs");
  const selected = rows.filter(row => !omitted.has(row.label) && (row.barcode || !barcodeOnly.has(row.label)));
  const summary = { experiment, observedQueries, maskedQueries, links: links.length, replayRows: selected.length,
    barcodeRows: selected.filter(r => r.barcode).length, omittedRows: rows.length - selected.length };
  return {
    corpus: { formatVersion: 1, source: corpus.source, experiment, rows: selected },
    manifest: { formatVersion: 1, experiment, links: links.sort((a, b) =>
      a.player.localeCompare(b.player) || a.known.localeCompare(b.known)) },
    summary,
  };
}

if (require.main === module) {
  try {
    const { values, positionals } = parseArgs({ options: {
      "mask-named": { type: "boolean" }, "allow-same-account": { type: "boolean" },
    }, allowPositionals: true });
    if (positionals.length !== 4) throw new Error("Invalid arguments");
    const [roster, corpus, index, directory] = positionals;
    const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
    const result = linkPublicRoster(read(roster), read(corpus), read(index), {
      maskNamed: values["mask-named"], allowSameAccount: values["allow-same-account"],
    });
    fs.mkdirSync(directory, { mode: 0o700 });
    for (const key of ["corpus", "manifest"]) {
      fs.writeFileSync(path.join(directory, key + ".json"), JSON.stringify(result[key]) + "\n", { flag: "wx", mode: 0o600 });
    }
    process.stdout.write(JSON.stringify(result.summary) + "\n");
  } catch {
    process.stderr.write("Roster join failed. Check public links, replay observations, signatures and use a new output directory.\n");
    process.exitCode = 1;
  }
}

module.exports = { linkPublicRoster };
