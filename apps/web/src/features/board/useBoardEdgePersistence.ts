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
    const persist = (change: Parameters<typeof sendBoardEdgeChange>[0]) => {
      pendingSaves += 1;
      useBoardStore.getState().setEdgeSaving(true);
      chainRef.current = chainRef.current
        .then(() => sendBoardEdgeChange(change))
        .then(
          () => undefined,
          () => {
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
        if (!old) persist({ slateId, actorId, edgeId, kind: "create", edge });
        else if (old.label !== edge.label) {
          persist({ slateId, actorId, edgeId, kind: "update", label: edge.label ?? null });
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
          persist({ slateId, actorId, edgeId, kind: "delete" });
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
      return true;
    } catch {
      return false;
    }
  }, [actorId, canEdit, slateId]);
}
