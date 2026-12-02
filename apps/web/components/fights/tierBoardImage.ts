import { downloadBlob } from "@/lib/battleReportImage";
import { matchupUnits, TIER_NAMES, unitLabel, type Matchup, type TierName } from "@/lib/fights/model";
import { reportPng } from "@/lib/instant/reportCard";
import { getIconPath } from "@/lib/sc2-icons";
import { shareReportPalette, unitTierBoardPalette } from "@/lib/shareReportPalette";

const PALETTE = {
  ...unitTierBoardPalette.image,
  ink: shareReportPalette.weeklyText,
  muted: shareReportPalette.weeklyMuted,
};
const PAD = 28;
const GAP = 8;
const RANK_WIDTH = 84;
const TILE_WIDTH = 96;
const TILE_HEIGHT = 76;
const COLUMNS = 9;
const BOARD_WIDTH = RANK_WIDTH + GAP + COLUMNS * (TILE_WIDTH + GAP);
const BOARD_TOP = 116;
const TRAY_HEADER = 42;

async function loadPortrait(unit: string) {
  const name = unitLabel(unit);
  const src = getIconPath(name, "unit");
  if (!src) return { name, portrait: null };

  const image = new Image();
  image.src = src;
  const portrait = await image.decode().then(() => image, () => null);
  return { name, portrait };
}

type UnitTile = Awaited<ReturnType<typeof loadPortrait>>;

function fillRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  color: string,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fillStyle = color;
  ctx.fill();
}

function drawUnitTile(ctx: CanvasRenderingContext2D, tile: UnitTile, x: number, y: number) {
  fillRoundedRect(ctx, x, y, TILE_WIDTH, TILE_HEIGHT, 7, PALETTE.edge);
  fillRoundedRect(ctx, x + 1, y + 1, TILE_WIDTH - 2, TILE_HEIGHT - 2, 6, PALETTE.tile);
  const center = x + TILE_WIDTH / 2;
  ctx.textAlign = "center";
  if (tile.portrait) {
    ctx.drawImage(tile.portrait, center - 24, y + 5, 48, 48);
  } else {
    ctx.fillStyle = PALETTE.muted;
    ctx.font = "700 18px system-ui";
    ctx.fillText(tile.name.slice(0, 3).toUpperCase(), center, y + 30);
  }
  ctx.fillStyle = PALETTE.ink;
  ctx.font = "600 12px system-ui";
  ctx.fillText(tile.name, center, y + 63, TILE_WIDTH - 8);
}

export async function downloadTierImage(matchup: Matchup, picks: Partial<Record<string, TierName>>): Promise<void> {
  const units = matchupUnits(matchup);
  const portraits = await Promise.all(units.map(loadPortrait));
  const rows = TIER_NAMES.map((tier) => {
    const isTray = tier === "Unranked";
    const entries = portraits.filter((_, index) => (picks[units[index]] ?? "Unranked") === tier);
    const lines = Math.max(1, Math.ceil(entries.length / COLUMNS));
    const height = lines * (TILE_HEIGHT + GAP) + GAP + (isTray ? TRAY_HEADER : 0);
    return { tier, isTray, entries, height };
  });

  const width = BOARD_WIDTH + PAD * 2;
  const height = BOARD_TOP + rows.reduce((sum, row) => sum + row.height + GAP, 0) + PAD;
  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Image export is unavailable.");

  ctx.scale(2, 2);
  ctx.fillStyle = PALETTE.background;
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = "middle";
  ctx.fillStyle = PALETTE.ink;
  ctx.font = "800 38px system-ui";
  ctx.fillText(`${matchup} Unit Tier List`, PAD, 47);
  ctx.fillStyle = PALETTE.muted;
  ctx.font = "600 16px system-ui";
  ctx.fillText("SC2 Tools · Personal rankings", PAD, 83);

  let y = BOARD_TOP;
  for (const { tier, isTray, entries, height: rowHeight } of rows) {
    fillRoundedRect(ctx, PAD, y, BOARD_WIDTH, rowHeight, 9, PALETTE.lane);
    if (isTray) {
      ctx.textAlign = "left";
      ctx.fillStyle = unitTierBoardPalette.ranks.Unranked;
      ctx.font = "700 16px system-ui";
      ctx.fillText(tier, PAD + 16, y + TRAY_HEADER / 2);
    } else {
      fillRoundedRect(ctx, PAD, y, RANK_WIDTH, rowHeight, 9, unitTierBoardPalette.ranks[tier]);
      ctx.textAlign = "center";
      ctx.fillStyle = unitTierBoardPalette.rankInk;
      ctx.font = "800 42px system-ui";
      ctx.fillText(tier, PAD + RANK_WIDTH / 2, y + rowHeight / 2);
    }

    const tileLeft = PAD + (isTray ? GAP : RANK_WIDTH + GAP);
    const tileTop = y + GAP + (isTray ? TRAY_HEADER : 0);
    if (!entries.length) {
      ctx.textAlign = "left";
      ctx.fillStyle = PALETTE.muted;
      ctx.font = "500 14px system-ui";
      ctx.fillText("No units", tileLeft + 12, tileTop + TILE_HEIGHT / 2);
    }
    entries.forEach((tile, index) => {
      const x = tileLeft + (index % COLUMNS) * (TILE_WIDTH + GAP);
      const tileY = tileTop + Math.floor(index / COLUMNS) * (TILE_HEIGHT + GAP);
      drawUnitTile(ctx, tile, x, tileY);
    });
    y += rowHeight + GAP;
  }

  downloadBlob(await reportPng(canvas), `sc2-tools-${matchup}-tiers.png`);
}
