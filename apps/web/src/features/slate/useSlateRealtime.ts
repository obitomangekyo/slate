import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useIdle } from "react-use";
import { useSlateStore } from "#/features/slate/useSlateStore";
import { flushQueuedSlateChanges, flushQueuedSlateEdgeChanges } from "#/lib/slate-cache";
import {
  type SlateMutationApplied,
  type SlatePresence,
  type SlatePresenceStatus,
  type SlatePreview,
  SOCKET_EVENTS,
  slateSocket,
} from "#/lib/slate-socket";

const PRESENCE_IDLE_TIMEOUT_MS = 2 * 60 * 1_000;
const PRESENCE_ACTIVITY_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel",
  "touchstart",
  "focus",
];

// Join one slate room and refresh its server snapshots only when a collaborator changes something.
export function useSlateRealtime(slateId: string, actorId: string | null) {
  const queryClient = useQueryClient();
  const [presence, setPresence] = useState<SlatePresence["users"]>([]);
  const isIdle = useIdle(PRESENCE_IDLE_TIMEOUT_MS, false, PRESENCE_ACTIVITY_EVENTS);
  const isIdleRef = useRef(isIdle);
  const sendPresenceStatusRef = useRef<(status: SlatePresenceStatus) => void>(() => undefined);

  useEffect(() => {
    isIdleRef.current = isIdle;
    sendPresenceStatusRef.current(isIdle ? "away" : "active");
  }, [isIdle]);

  const refreshSlateQueries = useCallback(
    ({
      slateId: changedSlateId,
      refreshSlate = true,
    }: {
      slateId: string;
      refreshSlate?: boolean;
    }) => {
      if (changedSlateId !== slateId) return;
      if (refreshSlate) queryClient.invalidateQueries({ queryKey: ["slates", slateId] });
      queryClient.invalidateQueries({ queryKey: ["slates", "pages"] });
      queryClient.invalidateQueries({ queryKey: ["slates", slateId, "activity"] });
    },
    [queryClient, slateId],
  );
  const applySlatePreview = useCallback(
    (preview: SlatePreview) => {
      if (preview.slateId !== slateId) return;
      useSlateStore.getState().applyRemotePreview(preview.nodeId, {
        ...(preview.position && { position: preview.position }),
        ...(preview.dimensions && { dimensions: preview.dimensions }),
      });
    },
    [slateId],
  );
  const applyNoteCollaboration = useCallback(
    (message: { slateId: string; nodeId: string; content: string }) => {
      if (message.slateId !== slateId) return;
      const store = useSlateStore.getState();
      store.setNodeCollaborating(message.nodeId, true);
      store.updateNodeContent(message.nodeId, message.content);
    },
    [slateId],
  );
  const updatePresence = useCallback(
    (nextPresence: SlatePresence) => {
      if (nextPresence.slateId === slateId) setPresence(nextPresence.users);
    },
    [slateId],
  );
  const applySlateMutation = useCallback(
    (mutation: SlateMutationApplied) => {
      if (mutation.slateId !== slateId) return;
      const store = useSlateStore.getState();
      // Apply accepted changes directly so collaborators see them without reloading the slate.
      const joinedNode = mutation.node;
      if (joinedNode) {
        if (store.editingNodeId === joinedNode.id) {
          queryClient.invalidateQueries({ queryKey: ["slates", slateId] });
        } else {
          store.mergeRemoteNodes([joinedNode]);
        }
      }
      if (mutation.deletedNodeId) store.removeRemoteNode(mutation.deletedNodeId);
      if (mutation.edge !== undefined) {
        const edgeId = mutation.edge?.id ?? mutation.deletedEdgeId;
        if (edgeId) store.applyRemoteEdgeMutation(edgeId, mutation.edge ?? null);
      } else if (mutation.deletedEdgeId) {
        store.applyRemoteEdgeMutation(mutation.deletedEdgeId, null);
      }
      queryClient.invalidateQueries({ queryKey: ["slates", slateId, "activity"] });
      queryClient.invalidateQueries({ queryKey: ["slates", "pages"] });
    },
    [queryClient, slateId],
  );
  const applySlateVotes = useCallback(
    (message: { slateId: string; nodeId: string; votes: string[] }) => {
      if (message.slateId === slateId)
        useSlateStore.getState().setNodeVotes(message.nodeId, message.votes);
    },
    [slateId],
  );

  useEffect(() => {
    let isJoined = false;
    let currentPresenceStatus: SlatePresenceStatus | null = null;
    const setNetworkState = useSlateStore.getState().setNetworkState;
    setNetworkState(
      !navigator.onLine ? "offline" : slateSocket.connected ? "reconnecting" : "connecting",
    );
    const sendPresenceStatus = (status: SlatePresenceStatus) => {
      if (!isJoined || !slateSocket.connected || currentPresenceStatus === status) return;
      currentPresenceStatus = status;
      slateSocket.emit(SOCKET_EVENTS.SLATE_PRESENCE_UPDATE, { slateId, status });
    };
    sendPresenceStatusRef.current = sendPresenceStatus;
    const handleDisconnect = () => {
      isJoined = false;
      currentPresenceStatus = null;
      setPresence([]);
      setNetworkState(navigator.onLine ? "reconnecting" : "offline");
    };

    const joinSlate = () => {
      isJoined = false;
      slateSocket.emit(SOCKET_EVENTS.SLATE_JOIN, slateId, (result) => {
        if (!result.ok) {
          setNetworkState(navigator.onLine ? "reconnecting" : "offline");
          return;
        }
        isJoined = true;
        setNetworkState(navigator.onLine ? "connected" : "offline");
        sendPresenceStatus(isIdleRef.current ? "away" : "active");
        window.dispatchEvent(new CustomEvent("slate:slate-joined", { detail: slateId }));
        // Replay saved work only after the server has let this client into the slate room.
        if (actorId) syncQueuedSlateMutations(slateId, actorId);
      });
    };
    const handleConnect = () => {
      setNetworkState(navigator.onLine ? "reconnecting" : "offline");
      joinSlate();
    };
    const handleOnline = () => {
      setNetworkState("reconnecting");
      if (slateSocket.connected) joinSlate();
      else slateSocket.connect();
    };
    const handleOffline = () => setNetworkState("offline");

    slateSocket.on("connect", handleConnect);
    slateSocket.on("disconnect", handleDisconnect);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    slateSocket.on(SOCKET_EVENTS.SLATE_CHANGED, refreshSlateQueries);
    slateSocket.on(SOCKET_EVENTS.SLATE_PRESENCE, updatePresence);
    slateSocket.on(SOCKET_EVENTS.SLATE_MUTATION_APPLIED, applySlateMutation);
    slateSocket.on(SOCKET_EVENTS.SLATE_VOTES_UPDATED, applySlateVotes);
    slateSocket.on(SOCKET_EVENTS.SLATE_PREVIEW, applySlatePreview);
    slateSocket.on(SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE, applyNoteCollaboration);
    if (slateSocket.connected) joinSlate();
    else slateSocket.connect();

    return () => {
      sendPresenceStatusRef.current = () => undefined;
      slateSocket.off("connect", handleConnect);
      slateSocket.off("disconnect", handleDisconnect);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      slateSocket.off(SOCKET_EVENTS.SLATE_CHANGED, refreshSlateQueries);
      slateSocket.off(SOCKET_EVENTS.SLATE_PRESENCE, updatePresence);
      slateSocket.off(SOCKET_EVENTS.SLATE_MUTATION_APPLIED, applySlateMutation);
      slateSocket.off(SOCKET_EVENTS.SLATE_VOTES_UPDATED, applySlateVotes);
      slateSocket.off(SOCKET_EVENTS.SLATE_PREVIEW, applySlatePreview);
      slateSocket.off(SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE, applyNoteCollaboration);
      slateSocket.emit(SOCKET_EVENTS.SLATE_LEAVE, slateId);
      slateSocket.disconnect();
    };
  }, [
    actorId,
    applySlateMutation,
    applySlateVotes,
    applySlatePreview,
    applyNoteCollaboration,
    refreshSlateQueries,
    slateId,
    updatePresence,
  ]);

  return presence;
}

async function syncQueuedSlateMutations(slateId: string, actorId: string) {
  const store = useSlateStore.getState();
  store.beginSyncOperation();
  try {
    const savedNodes = await flushQueuedSlateChanges(slateId, actorId);
    for (const node of savedNodes) {
      useSlateStore.getState().setNodeServerVersion(node.id, node.version, node.updatedAt);
      useSlateStore.getState().markNodeSaved(node.id);
    }
    await flushQueuedSlateEdgeChanges(slateId, actorId);
    for (const edgeId of Object.keys(useSlateStore.getState().pendingEdgeSnapshots)) {
      useSlateStore.getState().clearPendingEdgeSnapshot(edgeId);
    }
    store.setHasQueuedChanges(false);
  } catch {
    // Failed mutations remain queued with their original mutation IDs for the next reconnect.
    store.setHasQueuedChanges(true);
  } finally {
    store.finishSyncOperation();
  }
}
