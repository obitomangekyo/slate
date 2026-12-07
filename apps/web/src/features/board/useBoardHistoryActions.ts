import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { toastManager } from "#/components/ui/toast";
import { useBoardStore } from "#/features/board/useBoardStore";
import { boardSocket, SOCKET_EVENTS } from "#/lib/board-socket";

// The server owns the shared undo/redo stacks so everyone follows one board timeline.
export function useBoardHistoryActions(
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
      // Save the last local edit first so undo always targets the true latest board action.
      const saved = await flushPendingChanges();
      if (!saved || !boardSocket.connected) {
        if (saved) {
          toastManager.add({
            type: "error",
            title: "Board history is disconnected",
            description: "Reconnect to the board before using shared undo or redo.",
          });
        }
        pendingRef.current = false;
        setPendingDirection(null);
        return;
      }
      boardSocket.emit(
        SOCKET_EVENTS.BOARD_HISTORY_STEP,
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
          const store = useBoardStore.getState();
          if (result.kind === "node") {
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
          queryClient.invalidateQueries({ queryKey: ["boards", slateId, "activity"] });
        },
      );
    },
    [flushPendingChanges, queryClient, slateId],
  );

  const undo = useCallback(() => stepHistory("undo"), [stepHistory]);
  const redo = useCallback(() => stepHistory("redo"), [stepHistory]);
  return { undo, redo, pendingDirection };
}
