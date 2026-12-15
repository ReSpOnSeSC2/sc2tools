import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui";
import { useFingerprintSubject } from "./FingerprintSubject";

export function CandidatesSkeleton() {
  const { aliases } = useFingerprintSubject();
  return (
    <div
      className="space-y-3"
      aria-busy="true"
      aria-label={aliases ? "Loading possible aliases" : "Loading possible identity matches"}
    >
      <div className="h-20 animate-pulse rounded-xl border border-border bg-bg-elevated/50" />
      {Array.from({ length: 3 }).map((_, index) => (
        <div
          key={index}
          className="grid animate-pulse gap-3 rounded-xl border border-border p-4 sm:grid-cols-3"
        >
          <div className="h-5 rounded bg-bg-elevated sm:col-span-1" />
          <div className="h-5 rounded bg-bg-elevated" />
          <div className="h-5 rounded bg-bg-elevated" />
        </div>
      ))}
    </div>
  );
}

export function LoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  const { aliases } = useFingerprintSubject();
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-4 rounded-xl border border-danger/40 bg-danger/10 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <p className="font-semibold text-text">
          {aliases ? "Couldn’t check possible aliases" : "Couldn't compare identity patterns"}
        </p>
        <p className="mt-1 text-caption text-text-muted">
          {message || "Try again in a moment."}
        </p>
      </div>
      <Button
        variant="secondary"
        size="sm"
        onClick={onRetry}
        iconLeft={<RefreshCw className="h-4 w-4" aria-hidden />}
      >
        Try again
      </Button>
    </div>
  );
}
