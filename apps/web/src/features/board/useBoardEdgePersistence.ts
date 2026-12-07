import type { CanvasEdge } from "@slate/shared";
import { useCallback, useEffect, useRef } from "react";
import { toastManager } from "#/components/ui/toast";
import { useBoardStore } from "#/features/board/useBoardStore";
import {
  cancelQueuedBoardEdgeChange,
  flushQueuedBoardEdgeChanges,
  sendBoardEdgeChange,
} from "#/lib/board-cache";

export function useBoardEdgePersistence(slateId: string, actorId: string | null, canEdit: boolean) {
  // Send edge edits in order so quick create, rename, and delete actions arrive in that same order.
  const chainRef = useRef(Promise.resolve());
  useEffect(() => {
    if (!canEdit || !actorId) return;
    let previous = { ...useBoardStore.getState().edges };
    let pendingSaves = 0;
    const persist = (
      change: Parameters<typeof sendBoardEdgeChange>[0],
      snapshot: CanvasEdge | null,
    ) => {
      const store = useBoardStore.getState();
      if (!(change.edgeId in store.pendingEdgeSnapshots)) {
        store.setPendingEdgeSnapshot(change.edgeId, snapshot);
      }
      pendingSaves += 1;
      useBoardStore.getState().setEdgeSaving(true);
      chainRef.current = chainRef.current
        .then(() => sendBoardEdgeChange(change))
        .then(
          () => useBoardStore.getState().clearPendingEdgeSnapshot(change.edgeId),
          (error: unknown) => {
            if (isRejectedMutation(error)) {
              useBoardStore.getState().rollbackEdge(change.edgeId);
              toastManager.add({
                type: "error",
                title: "This connection change could not be applied",
                description:
                  "The connection was restored to its last confirmed state. Your change is kept on this device for review.",
              });
              return;
            }
            useBoardStore.getState().setHasQueuedChanges(true);
            toastManager.add({
              type: "error",
              title: "Connection saved on this device",
              description: "It will sync when the board reconnects.",
            });
          },
        )
        .finally(() => {
          pendingSaves -= 1;
          if (pendingSaves === 0) useBoardStore.getState().setEdgeSaving(false);
        });
    };
    const unsubscribe = useBoardStore.subscribe((state) => {
      const next = state.edges;
      // Update the snapshot before actions below can synchronously notify this subscriber again.
      const previousEdges = previous;
      previous = { ...next };
      for (const [edgeId, edge] of Object.entries(next)) {
        if (state.remoteEdgeChangeIds.has(edgeId)) {
          queueMicrotask(() => useBoardStore.getState().acknowledgeRemoteEdgeMutation(edgeId));
          continue;
        }
        const old = previousEdges[edgeId];
        if (!old) persist({ slateId, actorId, edgeId, kind: "create", edge }, null);
        else if (old.label !== edge.label) {
          persist({ slateId, actorId, edgeId, kind: "update", label: edge.label ?? null }, old);
        }
      }
      for (const edgeId of Object.keys(previousEdges)) {
        if (next[edgeId]) continue;
        if (state.remoteEdgeChangeIds.has(edgeId)) {
          queueMicrotask(() => useBoardStore.getState().acknowledgeRemoteEdgeMutation(edgeId));
          continue;
        }
        // Deleting a note already removes its incident edges atomically on the API.
        const edge = previousEdges[edgeId];
        if (!edge) continue;
        // Deleting a note already removes its lines on the server, so do not send duplicate deletes.
        const noteAlsoDeleted = !state.nodes[edge.sourceNodeId] || !state.nodes[edge.targetNodeId];
        if (noteAlsoDeleted) {
          cancelQueuedBoardEdgeChange(slateId, actorId, edgeId);
        } else {
          persist({ slateId, actorId, edgeId, kind: "delete" }, edge);
        }
      }
    });
    return () => {
      unsubscribe();
    };
  }, [actorId, canEdit, slateId]);

  return useCallback(async () => {
    await chainRef.current;
    if (!canEdit || !actorId) return true;
    if (!navigator.onLine) return false;
    try {
      await flushQueuedBoardEdgeChanges(slateId, actorId);
      for (const edgeId of Object.keys(useBoardStore.getState().pendingEdgeSnapshots)) {
        useBoardStore.getState().clearPendingEdgeSnapshot(edgeId);
      }
      return true;
    } catch {
      return false;
    }
  }, [actorId, canEdit, slateId]);
}

function isRejectedMutation(error: unknown) {
  if (!error || typeof error !== "object") return false;
  if ("status" in error && typeof error.status === "number")
    return error.status >= 400 && error.status < 500;
  if ("response" in error && error.response && typeof error.response === "object") {
    const response = error.response;
    return "status" in response && typeof response.status === "number"
      ? response.status >= 400 && response.status < 500
      : false;
  }
  return false;
}
