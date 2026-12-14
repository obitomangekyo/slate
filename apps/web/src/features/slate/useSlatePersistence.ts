import type { SlateNoteNode } from "@slate/shared";
import { useDebouncedCallback } from "@tanstack/react-pacer";
import { useCallback, useEffect, useRef } from "react";
import { toastManager } from "#/components/ui/toast";
import { useSlateStore } from "#/features/slate/useSlateStore";
import {
  cacheSlateItems,
  flushCachedSlateItems,
  queueSlateChange,
  sendSlateChange,
} from "#/lib/slate-cache";

// Keep the latest known server versions between renders so offline writes can be replayed safely.
export function useSlatePersistence(
  slateId: string,
  actorId: string | undefined,
  canEdit: boolean,
) {
  const baselineRef = useRef(new Map<string, SlateNoteNode>());
  const dirtyNodesRef = useRef(new Map<string, SlateNoteNode | null>());
  const saveChainRef = useRef(Promise.resolve());
  const activeFlushRef = useRef<Promise<boolean> | null>(null);
  const cacheErrorNotifiedRef = useRef(false);
  const cacheWritePromiseRef = useRef<Promise<void> | null>(null);
  const reportCacheFailure = useCallback(() => {
    const store = useSlateStore.getState();
    if (store.slateId !== slateId) return;
    store.setLocalCacheError(true);
    if (cacheErrorNotifiedRef.current) return;
    cacheErrorNotifiedRef.current = true;
    toastManager.add({
      type: "error",
      title: "This device could not save your slate",
      description:
        "Server sync may still work, but the latest changes might not survive a refresh until local storage recovers.",
    });
  }, [slateId]);
  const markCacheSaved = useCallback(() => {
    const store = useSlateStore.getState();
    if (store.slateId !== slateId) return;
    cacheErrorNotifiedRef.current = false;
    store.setLocalCacheError(false);
  }, [slateId]);

  const performFlushDirtyNodes = useCallback(async () => {
    let savedAll = true;
    while (dirtyNodesRef.current.size > 0) {
      const dirtyNodes = [...dirtyNodesRef.current];
      useSlateStore.getState().setNodeSaving(true);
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

      // The chain above preserves write order; the loop drains edits made during an active flush.
      // eslint-disable-next-line no-await-in-loop -- Wait for this batch before draining newer edits.
      await Promise.all(pendingSaves);
    }

    const store = useSlateStore.getState();
    if (!savedAll) store.setHasQueuedChanges(true);
    store.setNodeSaving(false);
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

  const flushPendingNodes = useCallback(async () => {
    const hadCacheError = useSlateStore.getState().hasLocalCacheError;
    const [nodesSaved, cacheSaved] = await Promise.all([
      flushDirtyNodes(),
      flushCachedSlateItems(slateId).then(
        (flushed) => {
          if (flushed) markCacheSaved();
          return flushed || !hadCacheError;
        },
        () => {
          reportCacheFailure();
          return false;
        },
      ),
    ]);
    return nodesSaved && cacheSaved;
  }, [flushDirtyNodes, markCacheSaved, reportCacheFailure, slateId]);

  useEffect(() => {
    if (!canEdit || !actorId) return;
    baselineRef.current = new Map(
      Object.values(useSlateStore.getState().nodes).map((node) => [node.id, node]),
    );

    const unsubscribe = useSlateStore.subscribe((state, previous) => {
      if (state.nodes !== previous.nodes || state.edges !== previous.edges) {
        const cacheWrite = cacheSlateItems(
          slateId,
          Object.values(state.nodes),
          Object.values(state.edges),
        );
        if (cacheWritePromiseRef.current !== cacheWrite) {
          cacheWritePromiseRef.current = cacheWrite;
          cacheWrite.then(markCacheSaved, reportCacheFailure).finally(() => {
            if (cacheWritePromiseRef.current === cacheWrite) {
              cacheWritePromiseRef.current = null;
            }
          });
        }
      }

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
        if (!saved && !state.unsavedNodeIds.has(nodeId)) continue;
        const persistenceNode = state.transientNodeIds.has(nodeId)
          ? saved
            ? { ...node, position: saved.position, dimensions: saved.dimensions }
            : null
          : node;
        if (!persistenceNode) continue;
        if (
          saved &&
          saved.content === persistenceNode.content &&
          saved.color === persistenceNode.color &&
          saved.position.x === persistenceNode.position.x &&
          saved.position.y === persistenceNode.position.y &&
          saved.dimensions.width === persistenceNode.dimensions.width &&
          saved.dimensions.height === persistenceNode.dimensions.height
        )
          continue;
        if (!(nodeId in state.pendingSnapshots)) {
          useSlateStore.getState().setPendingNodeSnapshot(nodeId, saved ?? null);
        }
        dirtyNodesRef.current.set(nodeId, persistenceNode);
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
      const currentStore = useSlateStore.getState();
      if (currentStore.slateId === slateId) {
        for (const nodeId of currentStore.transientNodeIds) {
          const node = currentStore.nodes[nodeId];
          if (node) currentStore.moveNode(nodeId, node.position);
        }
      }
      unsubscribe();
      flushCachedSlateItems(slateId).then((flushed) => {
        if (flushed) markCacheSaved();
      }, reportCacheFailure);
      // Commit pending changes before this slate's persistence observer is removed.
      flushDirtyNodes();
    };
  }, [
    actorId,
    canEdit,
    flushDirtyNodes,
    markCacheSaved,
    reportCacheFailure,
    scheduleFlush,
    slateId,
  ]);

  return flushPendingNodes;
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
