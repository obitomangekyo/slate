import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { toastManager } from "#/components/ui/toast";
import { useSlateStore } from "#/features/slate/useSlateStore";
import { SOCKET_EVENTS, slateSocket } from "#/lib/slate-socket";

// The server owns the shared undo/redo stacks so everyone follows one slate timeline.
export function useSlateHistoryActions(
  slateId: string,
  flushPendingChanges: () => Promise<boolean>,
) {
  const queryClient = useQueryClient();
  const pendingRef = useRef(false);
  const [pendingDirection, setPendingDirection] = useState<"undo" | "redo" | null>(null);

  const stepHistory = useCallback(
    async (direction: "undo" | "redo") => {
      if (pendingRef.current) return;
      pendingRef.current = true;
      setPendingDirection(direction);
      // Save the last local edit first so undo always targets the true latest slate action.
      const saved = await flushPendingChanges();
      if (!saved || !slateSocket.connected) {
        if (saved) {
          toastManager.add({
            type: "error",
            title: "Slate history is disconnected",
            description: "Reconnect to the slate before using shared undo or redo.",
          });
        }
        pendingRef.current = false;
        setPendingDirection(null);
        return;
      }
      slateSocket.emit(
        SOCKET_EVENTS.SLATE_HISTORY_STEP,
        { slateId, direction },
        (acknowledgement) => {
          pendingRef.current = false;
          setPendingDirection(null);
          if (!acknowledgement.ok) {
            toastManager.add({
              type: "error",
              title: `Could not ${direction} this change`,
              description: acknowledgement.error.message,
            });
            return;
          }
          const result = acknowledgement.data;
          if (result.kind === "empty") {
            toastManager.add({ title: result.message });
            return;
          }
          const store = useSlateStore.getState();
          if (result.kind === "slate") {
            store.setEditingNode(null);
            store.mergeRemoteNodes([result.node]);
          } else if (result.kind === "edge") {
            // Replace or remove the local line with the exact version the server restored.
            if (result.edge)
              store.mergeRemoteEdges([
                ...Object.values(store.edges).filter((edge) => edge.id !== result.edgeId),
                result.edge,
              ]);
            else
              store.mergeRemoteEdges(
                Object.values(store.edges).filter((edge) => edge.id !== result.edgeId),
              );
          } else {
            store.removeRemoteNode(result.nodeId);
          }
          toastManager.add({ type: "success", title: result.message });
          queryClient.invalidateQueries({ queryKey: ["slates", slateId, "activity"] });
        },
      );
    },
    [flushPendingChanges, queryClient, slateId],
  );

  const undo = useCallback(() => stepHistory("undo"), [stepHistory]);
  const redo = useCallback(() => stepHistory("redo"), [stepHistory]);
  return { undo, redo, pendingDirection };
}
