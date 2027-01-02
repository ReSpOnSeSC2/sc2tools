"use strict";

/**
 * Player-name normalisation shared by every comparison between a live
 * envelope's names (raw ``/game`` names, possibly clan-tagged and carrying a
 * BattleTag discriminator) and a replay's ``opponent.displayName`` (clan tag
 * already stripped by the agent's ``_sanitize_name``).
 */

const { isBarcodeName } = require("./barcodeName");

const LEADING_CLAN_TAG_RE = /^\s*\[[^\]]*\]\s*/u;
const TRAILING_DISCRIMINATOR_RE = /#\d+$/u;

/**
 * A name without one leading ``[TAG]`` clan tag, a trailing ``#1234``
 * discriminator and the spaces around it. Nothing else changes: letter case
 * and look-alike glyphs stay, so two barcodes can still be told apart.
 *
 * Example: `barePlayerName(" [oM]Ember#123 ")` → "Ember".
 *
 * @param {unknown} value
 * @returns {string} "" for non-strings and blank names
 */
function barePlayerName(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(LEADING_CLAN_TAG_RE, "")
    .trim()
    .replace(TRAILING_DISCRIMINATOR_RE, "")
    .trim();
}

/**
 * NFC, strip one leading ``[TAG]`` clan tag and the spaces around it, strip a
 * trailing ``#1234`` discriminator, trim, lowercase.
 *
 * Example: `normalizePlayerName(" [oM]Cure#123 ")` → "cure".
 *
 * @param {unknown} value
 * @returns {string} "" for non-strings and blank names
 */
function normalizePlayerName(value) {
  return typeof value === "string" ? barePlayerName(value.normalize("NFC")).toLowerCase() : "";
}

// A live name is a barcode by the same rule as every stored name.
module.exports = { barePlayerName, normalizePlayerName, isLiveBarcode: isBarcodeName };
