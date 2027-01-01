import { formatDateTime, formatNumber, formatPercent } from "@/lib/i18n/format";
import { AdminTable, type AdminColumn } from "./AdminTable";
import type { OutboundBandwidth } from "./adminTypes";
import { formatBytes } from "./format";

type Destination = OutboundBandwidth["destinations"][number];

// Missing or partial telemetry must not look like a quiet hour.
function reported(snapshot?: OutboundBandwidth | null): snapshot is OutboundBandwidth {
  if (!snapshot || !Array.isArray(snapshot.destinations)) return false;
  const { startedAt, windowStart, measuredAt } = snapshot;
  if (!(Date.parse(startedAt) <= Date.parse(windowStart) && Date.parse(windowStart) <= Date.parse(measuredAt))) return false;
  let sent = 0, received = 0;
  for (const row of snapshot.destinations) {
    if (typeof row?.destination !== "string" || !row.destination.trim()
      || !Number.isSafeInteger(row.sentBytes) || row.sentBytes < 0
      || !Number.isSafeInteger(row.receivedBytes) || row.receivedBytes < 0) return false;
    sent += row.sentBytes;
    received += row.receivedBytes;
  }
  return sent === snapshot.sentBytes && received === snapshot.receivedBytes;
}

function Bytes({ value }: { value: number }) {
  return <span title={`${formatNumber(value)} bytes`}>{formatBytes(value)}</span>;
}

function SentShare({ sent, total }: { sent: number; total: number }) {
  if (!total) return <><span aria-hidden>—</span><span className="sr-only">No bytes sent</span></>;
  const fraction = sent / total;
  const label = fraction > 0 && fraction < 0.001 ? `<${formatPercent(0.001, { maximumFractionDigits: 1 })}`
    : fraction > 0.999 && fraction < 1 ? `>${formatPercent(0.999, { maximumFractionDigits: 1 })}`
      : formatPercent(fraction, { maximumFractionDigits: 1 });
  return (
    <span className="inline-flex items-center gap-2 tabular-nums">
      <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded-full bg-bg-elevated sm:w-24">
        <span className="block h-full rounded-full bg-accent" style={{ width: `${fraction * 100}%` }} />
      </span>
      <span className="w-14 text-right">{label}</span>
    </span>
  );
}

export function OutboundBandwidthPanel({ snapshot }: { snapshot?: OutboundBandwidth | null }) {
  const data = reported(snapshot) ? snapshot : null;
  const columns: AdminColumn<Destination>[] = [
    { key: "destination", label: "Destination", mobile: "title", render: row => row.destination },
    { key: "sent", label: "Sent", mobile: "field", align: "right", render: row => <Bytes value={row.sentBytes} /> },
    { key: "share", label: "Share of sent", mobile: "field", align: "right",
      render: row => <SentShare sent={row.sentBytes} total={data?.sentBytes ?? 0} /> },
    { key: "received", label: "Received", mobile: "field", align: "right", render: row => <Bytes value={row.receivedBytes} /> },
  ];
  return (
    <section aria-labelledby="outbound-bandwidth-heading" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="space-y-1">
          <h2 id="outbound-bandwidth-heading" className="text-h3 font-semibold text-text">Outbound bandwidth</h2>
          {data ? <p className="text-caption text-text-muted">
            {data.windowStart === data.startedAt ? "Since startup" : "Rolling hour"} ·{" "}
            <time dateTime={data.windowStart}>{formatDateTime(data.windowStart)}</time> –{" "}
            <time dateTime={data.measuredAt}>{formatDateTime(data.measuredAt)}</time>
          </p> : <p className="text-caption text-text-muted">Bandwidth measurements are unavailable.</p>}
        </div>
        {data ? <p className="text-body tabular-nums text-text">
          <strong><Bytes value={data.sentBytes} /> sent</strong> · <Bytes value={data.receivedBytes} /> received
        </p> : null}
      </div>
      {data ? <>
        <AdminTable columns={columns} caption="Bandwidth by destination" rowKey={row => row.destination}
          rows={[...data.destinations].sort((a, b) => b.sentBytes - a.sentBytes)}
          empty={<p className="text-body text-text-muted">No traffic recorded in this window.</p>} />
        <p className="text-caption text-text-muted">
          This API instance tracks data on TCP connections it opens. Measurements cover up to one hour,
          reset on restart and exclude replies to clients and network overhead. Render’s bill can include additional traffic.
          {data.destinations.some(row => row.destination === "Other") ? " Other groups unrecognized destinations." : null}
        </p>
      </> : null}
    </section>
  );
}
