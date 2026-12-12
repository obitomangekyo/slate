import type { SlateNoteNode } from "@slate/shared";
import { useDebouncedCallback } from "@tanstack/react-pacer";
import { useCallback, useEffect, useRef } from "react";
import { toastManager } from "#/components/ui/toast";
import { useSlateStore } from "#/features/slate/useSlateStore";
import { cacheSlateItems, queueSlateChange, sendSlateChange } from "#/lib/slate-cache";

// Keep the latest known server versions between renders so offline writes can be replayed safely.
export function useSlatePersistence(slateId: string, actorId: string | null, canEdit: boolean) {
  const baselineRef = useRef(new Map<string, SlateNoteNode>());
  const dirtyNodesRef = useRef(new Map<string, SlateNoteNode | null>());
  const saveChainRef = useRef(Promise.resolve());
  const activeFlushRef = useRef<Promise<boolean> | null>(null);

  const performFlushDirtyNodes = useCallback(async () => {
    let savedAll = true;
    const dirtyNodes = [...dirtyNodesRef.current];
    if (dirtyNodes.length > 0) useSlateStore.getState().setNodeSaving(true);
    const pendingSaves: Promise<void>[] = [];
    dirtyNodesRef.current.clear();

    for (const [nodeId, node] of dirtyNodes) {
      const previous = baselineRef.current.get(nodeId);
      if (!node && !previous) {
        // A note created and removed before it reached the server can be dropped from the queue.
        if (actorId) {
          const nextDelete = saveChainRef.current.then(async () => {
            const saved = baselineRef.current.get(nodeId);
            if (!saved) {
              await queueSlateChange({ slateId, actorId, nodeId, kind: "delete" });
              return;
            }
            await sendSlateChange({
              slateId,
              actorId,
              nodeId,
              kind: "delete",
              version: saved.version,
            });
            baselineRef.current.delete(nodeId);
            useSlateStore.getState().markNodeDeletedOnServer(nodeId);
          });
          saveChainRef.current = nextDelete.catch(() => undefined);
          pendingSaves.push(
            nextDelete.catch((error: unknown) => {
              savedAll = false;
              if (isRejectedMutation(error)) {
                useSlateStore.getState().rollbackNode(nodeId);
                showConflictError();
                return;
              }
              showQueuedDeleteError();
            }),
          );
        }
        continue;
      }
      if (!actorId) continue;

      const change: Parameters<typeof sendSlateChange>[0] = node
        ? previous
          ? {
              slateId,
              actorId,
              nodeId,
              kind: "update",
              node,
              before: previous,
              version: previous.version,
            }
          : { slateId, actorId, nodeId, kind: "create", node }
        : { slateId, actorId, nodeId, kind: "delete", version: previous?.version ?? 0 };

      // Keep mutations for one slate in order; every replay uses the newest confirmed version.
      const nextSave = saveChainRef.current.then(async () => {
        const savedNode = await sendSlateChange(change);
        if (savedNode) {
          baselineRef.current.set(nodeId, savedNode);
          useSlateStore
            .getState()
            .setNodeServerVersion(nodeId, savedNode.version, savedNode.updatedAt);
          useSlateStore.getState().markNodeSaved(nodeId);
        } else if (change.kind === "delete") {
          baselineRef.current.delete(nodeId);
          useSlateStore.getState().markNodeDeletedOnServer(nodeId);
        }
      });
      saveChainRef.current = nextSave.catch(() => undefined);
      pendingSaves.push(
        nextSave.catch((error: unknown) => {
          savedAll = false;
          if (isRejectedMutation(error)) {
            useSlateStore.getState().rollbackNode(nodeId);
            showConflictError();
            return;
          }
          showQueuedSaveError();
        }),
      );
    }

    // The chain above preserves write order; this only waits for the completed batch.
    await Promise.all(pendingSaves);
    const store = useSlateStore.getState();
    if (!savedAll) store.setHasQueuedChanges(true);
    if (dirtyNodesRef.current.size === 0) store.setNodeSaving(false);
    return savedAll;
  }, [actorId, slateId]);

  const flushDirtyNodes = useCallback(() => {
    if (activeFlushRef.current) return activeFlushRef.current;
    const flush = performFlushDirtyNodes();
    activeFlushRef.current = flush;
    const clearFlush = () => {
      if (activeFlushRef.current === flush) activeFlushRef.current = null;
    };
    flush.then(clearFlush, clearFlush);
    return flush;
  }, [performFlushDirtyNodes]);

  // TanStack Pacer coalesces a burst of typing or dragging into the latest slate state.
  const scheduleFlush = useDebouncedCallback(
    () => {
      flushDirtyNodes();
    },
    { wait: 700 },
  );

  useEffect(() => {
    if (!canEdit || !actorId) return;
    baselineRef.current = new Map(
      Object.values(useSlateStore.getState().nodes).map((node) => [node.id, node]),
    );

    const unsubscribe = useSlateStore.subscribe((state, previous) => {
      // Store every local slate snapshot first; this is what makes a browser refresh recoverable.
      cacheSlateItems(slateId, Object.values(state.nodes), Object.values(state.edges)).catch(
        () => {},
      );

      for (const [nodeId, node] of Object.entries(state.nodes)) {
        if (node === previous.nodes[nodeId]) continue;
        if (state.remotePreviewNodeIds.has(nodeId)) {
          useSlateStore.getState().acknowledgeRemotePreview(nodeId);
          continue;
        }
        let saved = baselineRef.current.get(nodeId);
        if (saved && state.collaborativeNodeIds.has(nodeId) && saved.content !== node.content) {
          // Yjs has already durably merged this text through the collaboration
          // channel. Keep it in the local cache without sending a competing
          // version-checked note mutation for every editor transaction.
          saved = { ...saved, content: node.content };
          baselineRef.current.set(nodeId, saved);
        }
        if (!saved && !state.unsavedNodeIds.has(nodeId)) continue;
        if (saved && node.version > saved.version) {
          // This version came from the server, so update the baseline without echoing it back.
          if (dirtyNodesRef.current.has(nodeId)) {
            dirtyNodesRef.current.delete(nodeId);
            toastManager.add({
              type: "error",
              title: "A collaborator changed this note",
              description:
                "Their saved version is now on the slate. Copy any text you still need and reapply it.",
            });
          }
          baselineRef.current.set(nodeId, node);
          continue;
        }
        if (
          saved &&
          saved.content === node.content &&
          saved.color === node.color &&
          saved.position.x === node.position.x &&
          saved.position.y === node.position.y &&
          saved.dimensions.width === node.dimensions.width &&
          saved.dimensions.height === node.dimensions.height
        )
          continue;
        if (!(nodeId in state.pendingSnapshots)) {
          useSlateStore.getState().setPendingNodeSnapshot(nodeId, saved ?? null);
        }
        dirtyNodesRef.current.set(nodeId, node);
        useSlateStore.getState().setNodeSaving(true);
        scheduleFlush();
      }

      for (const nodeId of Object.keys(previous.nodes)) {
        if (state.nodes[nodeId]) continue;
        if (state.remoteDeletedNodeIds.has(nodeId)) {
          baselineRef.current.delete(nodeId);
          useSlateStore.getState().acknowledgeRemoteDeletion(nodeId);
          continue;
        }
        if (!(nodeId in state.pendingSnapshots)) {
          useSlateStore
            .getState()
            .setPendingNodeSnapshot(nodeId, baselineRef.current.get(nodeId) ?? null);
        }
        dirtyNodesRef.current.set(nodeId, null);
        useSlateStore.getState().setNodeSaving(true);
        scheduleFlush();
      }
    });

    return () => {
      unsubscribe();
      // Keep the local snapshot even if the component closes before the debounce fires.
      flushDirtyNodes();
    };
  }, [actorId, canEdit, flushDirtyNodes, scheduleFlush, slateId]);

  return flushDirtyNodes;
}

function showQueuedSaveError() {
  if (!navigator.onLine) return;
  toastManager.add({
    type: "error",
    title: "Change saved on this device",
    description: "It will sync when the slate reconnects. Check the activity panel for conflicts.",
  });
}

function showQueuedDeleteError() {
  toastManager.add({
    type: "error",
    title: "Could not delete note yet",
    description: "The deletion is saved on this device and will retry when the slate reconnects.",
  });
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

function showConflictError() {
  toastManager.add({
    type: "error",
    title: "This change could not be applied",
    description:
      "The note was restored to its last confirmed version. Your rejected change is kept on this device for review.",
  });
}
