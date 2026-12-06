import { cn } from "cn";
import { useBoardStore } from "#/features/board/useBoardStore";

export function BoardSyncIndicator() {
  const networkState = useBoardStore((state) => state.networkState);
  const isNodeSaving = useBoardStore((state) => state.isNodeSaving);
  const isEdgeSaving = useBoardStore((state) => state.isEdgeSaving);
  const pendingSyncOperations = useBoardStore((state) => state.pendingSyncOperations);
  const hasQueuedChanges = useBoardStore((state) => state.hasQueuedChanges);

  const status =
    networkState === "offline"
      ? { label: "Offline", color: "bg-clay" }
      : networkState === "connecting"
        ? { label: "Connecting...", color: "bg-clay animate-pulse" }
        : networkState === "reconnecting"
          ? { label: "Reconnecting...", color: "bg-clay animate-pulse" }
          : isNodeSaving || isEdgeSaving || pendingSyncOperations > 0
            ? { label: "Saving...", color: "bg-mineral animate-pulse" }
            : hasQueuedChanges
              ? { label: "Saved on this device", color: "bg-clay" }
              : { label: "Saved", color: "bg-mineral" };

  return (
    <output
      className="text-muted flex shrink-0 items-center gap-1.5 px-1.5 text-[11px]"
      aria-live="polite"
      aria-label={`Board sync status: ${status.label}`}
    >
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", status.color)} />
      {status.label}
    </output>
  );
}
