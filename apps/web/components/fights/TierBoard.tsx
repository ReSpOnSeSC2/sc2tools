import type { CSSProperties, HTMLAttributes, ReactNode, DragEventHandler } from "react";
import { ChevronDown } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { formatNumber } from "@/lib/i18n/format";
import { TIER_NAMES, unitLabel, type TierName } from "@/lib/fights/model";
import { unitTierBoardPalette } from "@/lib/shareReportPalette";
import styles from "./TierBoard.module.css";

type DropProps = Pick<HTMLAttributes<HTMLDivElement>, "onDragOver" | "onDragLeave" | "onDrop"> & {
  "data-drop-active"?: boolean;
};

export function TierRow({ tier, children, emptyText, dropProps }: {
  tier: TierName;
  children: ReactNode[];
  emptyText?: string;
  dropProps?: DropProps;
}) {
  const unranked = tier === "Unranked";
  return (
    <div
      {...dropProps}
      className={unranked ? styles.tray : styles.band}
      style={{ "--rank-color": unitTierBoardPalette.ranks[tier], "--rank-ink": unitTierBoardPalette.rankInk } as CSSProperties}
    >
      <h3 className={unranked ? styles.trayTitle : styles.rank}>
        {!unranked && <span className="sr-only">Tier </span>}{tier}
      </h3>
      {children.length > 0 ? <ul className={styles.tiles}>{children}</ul> :
        emptyText && <p className={styles.empty}>{emptyText}</p>}
    </div>
  );
}

type TileEditor = {
  tier: TierName;
  onMove: (tier: TierName) => void;
  onDragStart: DragEventHandler<HTMLDivElement>;
  onDragEnd: DragEventHandler<HTMLDivElement>;
};

export function UnitTile({ unit, editor, count }: { unit: string; editor: TileEditor; count?: never } |
  { unit: string; editor?: never; count: number }) {
  const label = unitLabel(unit);
  return (
    <li className={styles.tile}>
      <div className={styles.portrait} draggable={editor ? true : undefined}
        onDragStart={editor?.onDragStart} onDragEnd={editor?.onDragEnd}>
        <Icon name={label} kind="unit" size={48} className={styles.unitIcon} decorative />
      </div>
      <div className={styles.caption}>
        <span className={styles.unitName}>{label}</span>
        {editor ? <>
          <ChevronDown aria-hidden className="size-3 text-text-muted" />
          <select
            className={styles.unitSelect}
            id={`tier-for-${unit}`}
            aria-label={`Tier for ${label}`}
            value={editor.tier}
            onChange={(event) => editor.onMove(event.target.value as TierName)}
          >
            {TIER_NAMES.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </> : <span className={styles.fightCount}>{formatNumber(count)} {count === 1 ? "fight" : "fights"}</span>}
      </div>
    </li>
  );
}
