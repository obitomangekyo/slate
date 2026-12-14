import { cn } from "cn";
import { useEffect, useState } from "react";
import { toastManager } from "#/components/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "#/components/ui/tooltip";
import { useSlateStore } from "#/features/slate/useSlateStore";
import { countPendingSlateWork } from "#/lib/slate-cache";

export function SlateSyncIndicator({ slateId, actorId }: { slateId: string; actorId?: string }) {
  const networkState = useSlateStore((state) => state.networkState);
  const isNodeSaving = useSlateStore((state) => state.isNodeSaving);
  const isEdgeSaving = useSlateStore((state) => state.isEdgeSaving);
  const pendingSyncOperations = useSlateStore((state) => state.pendingSyncOperations);
  const hasQueuedChanges = useSlateStore((state) => state.hasQueuedChanges);
  const hasLocalCacheError = useSlateStore((state) => state.hasLocalCacheError);
  const hasTransientChanges = useSlateStore((state) => state.transientNodeIds.size > 0);
  const [pendingWork, setPendingWork] = useState(0);

  useEffect(() => {
    if (!actorId) return;
    let disposed = false;
    const refresh = () => {
      countPendingSlateWork(slateId, actorId).then((count) => {
        if (!disposed) setPendingWork(count);
      });
    };
    refresh();
    const timer = setInterval(refresh, 2_000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [actorId, slateId]);

  useEffect(() => {
    if (networkState !== "offline" || pendingWork === 0) return;
    const level = Math.floor((pendingWork - 1) / 3);
    const interval = Math.max(20_000, 120_000 - level * 20_000);
    const timer = setInterval(() => {
      if (useSlateStore.getState().networkState === "offline") {
        toastManager.add({
          type: "info",
          title: "Saved on this device",
          description: "Your work will sync when you reconnect. You can keep working.",
        });
      }
    }, interval);
    return () => clearInterval(timer);
  }, [networkState, pendingWork]);

  const status = hasLocalCacheError
    ? { label: "Device save failed", color: "bg-clay" }
    : networkState === "connecting"
      ? { label: "Connecting...", color: "bg-clay animate-pulse" }
      : networkState === "reconnecting"
        ? { label: "Reconnecting...", color: "bg-clay animate-pulse" }
        : isNodeSaving || isEdgeSaving || pendingSyncOperations > 0 || hasTransientChanges
          ? { label: "Saving...", color: "bg-mineral animate-pulse" }
          : hasQueuedChanges || pendingWork > 0
            ? {
                label: "Saved",
                color: "bg-amber-500",
                detail:
                  "Saved on this device and waiting to sync. It has not been saved to the server yet.",
              }
            : networkState === "offline"
              ? {
                  label: "Offline",
                  color: "bg-clay",
                  detail: "You are offline. No unsynced edits are currently queued.",
                }
              : { label: "Saved", color: "bg-mineral", detail: "Saved to the server." };

  return (
    <Tooltip>
      <TooltipTrigger className="text-muted flex shrink-0 items-center gap-1.5 px-1.5 text-[11px]">
        <output aria-live="polite" aria-label={`Slate sync status: ${status.label}`}>
          <span
            aria-hidden="true"
            className={cn("mr-1.5 inline-block size-1.5 rounded-full", status.color)}
          />
          {status.label}
        </output>
      </TooltipTrigger>
      <TooltipContent>{"detail" in status ? status.detail : status.label}</TooltipContent>
    </Tooltip>
  );
}
