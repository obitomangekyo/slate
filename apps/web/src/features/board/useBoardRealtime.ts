import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useIdle } from "react-use";
import { useBoardStore } from "#/features/board/useBoardStore";
import { flushQueuedBoardChanges, flushQueuedBoardEdgeChanges } from "#/lib/board-cache";
import {
  type BoardMutationApplied,
  type BoardPreview,
  boardSocket,
  type SlatePresence,
  type SlatePresenceStatus,
  SOCKET_EVENTS,
} from "#/lib/board-socket";

const PRESENCE_IDLE_TIMEOUT_MS = 2 * 60 * 1_000;
const PRESENCE_ACTIVITY_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel",
  "touchstart",
  "focus",
];

// Join one board room and refresh its server snapshots only when a collaborator changes something.
export function useBoardRealtime(slateId: string, actorId: string | null) {
  const queryClient = useQueryClient();
  const [presence, setPresence] = useState<SlatePresence["users"]>([]);
  const isIdle = useIdle(PRESENCE_IDLE_TIMEOUT_MS, false, PRESENCE_ACTIVITY_EVENTS);
  const isIdleRef = useRef(isIdle);
  const sendPresenceStatusRef = useRef<(status: SlatePresenceStatus) => void>(() => undefined);

  useEffect(() => {
    isIdleRef.current = isIdle;
    sendPresenceStatusRef.current(isIdle ? "away" : "active");
  }, [isIdle]);

  const refreshBoardQueries = useCallback(
    ({
      slateId: changedSlateId,
      refreshBoard = true,
    }: {
      slateId: string;
      refreshBoard?: boolean;
    }) => {
      if (changedSlateId !== slateId) return;
      if (refreshBoard) queryClient.invalidateQueries({ queryKey: ["slates", slateId] });
      queryClient.invalidateQueries({ queryKey: ["slates", "pages"] });
      queryClient.invalidateQueries({ queryKey: ["boards", slateId, "activity"] });
    },
    [queryClient, slateId],
  );
  const applyBoardPreview = useCallback(
    (preview: BoardPreview) => {
      if (preview.slateId !== slateId) return;
      useBoardStore.getState().applyRemotePreview(preview.nodeId, {
        ...(preview.position && { position: preview.position }),
        ...(preview.dimensions && { dimensions: preview.dimensions }),
      });
    },
    [slateId],
  );
  const applyNoteCollaboration = useCallback(
    (message: { slateId: string; nodeId: string; content: string }) => {
      if (message.slateId !== slateId) return;
      const store = useBoardStore.getState();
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
  const applyBoardMutation = useCallback(
    (mutation: BoardMutationApplied) => {
      if (mutation.slateId !== slateId) return;
      const store = useBoardStore.getState();
      // Apply accepted changes directly so collaborators see them without reloading the board.
      if (mutation.node) {
        if (store.editingNodeId === mutation.node.id) {
          queryClient.invalidateQueries({ queryKey: ["slates", slateId] });
        } else {
          store.mergeRemoteNodes([mutation.node]);
        }
      }
      if (mutation.deletedNodeId) store.removeRemoteNode(mutation.deletedNodeId);
      if (mutation.edge !== undefined) {
        const edgeId = mutation.edge?.id ?? mutation.deletedEdgeId;
        if (edgeId) store.applyRemoteEdgeMutation(edgeId, mutation.edge ?? null);
      } else if (mutation.deletedEdgeId) {
        store.applyRemoteEdgeMutation(mutation.deletedEdgeId, null);
      }
      queryClient.invalidateQueries({ queryKey: ["boards", slateId, "activity"] });
      queryClient.invalidateQueries({ queryKey: ["slates", "pages"] });
    },
    [queryClient, slateId],
  );
  const applyBoardVotes = useCallback(
    (message: { slateId: string; nodeId: string; votes: string[] }) => {
      if (message.slateId === slateId)
        useBoardStore.getState().setNodeVotes(message.nodeId, message.votes);
    },
    [slateId],
  );

  useEffect(() => {
    let isJoined = false;
    let currentPresenceStatus: SlatePresenceStatus | null = null;
    const setNetworkState = useBoardStore.getState().setNetworkState;
    setNetworkState(
      !navigator.onLine ? "offline" : boardSocket.connected ? "reconnecting" : "connecting",
    );
    const sendPresenceStatus = (status: SlatePresenceStatus) => {
      if (!isJoined || !boardSocket.connected || currentPresenceStatus === status) return;
      currentPresenceStatus = status;
      boardSocket.emit(SOCKET_EVENTS.BOARD_PRESENCE_UPDATE, { slateId, status });
    };
    sendPresenceStatusRef.current = sendPresenceStatus;
    const handleDisconnect = () => {
      isJoined = false;
      currentPresenceStatus = null;
      setPresence([]);
      setNetworkState(navigator.onLine ? "reconnecting" : "offline");
    };

    const joinBoard = () => {
      isJoined = false;
      boardSocket.emit(SOCKET_EVENTS.BOARD_JOIN, slateId, (result) => {
        if (!result.ok) {
          setNetworkState(navigator.onLine ? "reconnecting" : "offline");
          return;
        }
        isJoined = true;
        setNetworkState(navigator.onLine ? "connected" : "offline");
        sendPresenceStatus(isIdleRef.current ? "away" : "active");
        window.dispatchEvent(new CustomEvent("slate:board-joined", { detail: slateId }));
        // Replay saved work only after the server has let this client into the board room.
        if (actorId) syncQueuedBoardMutations(slateId, actorId);
      });
    };
    const handleConnect = () => {
      setNetworkState(navigator.onLine ? "reconnecting" : "offline");
      joinBoard();
    };
    const handleOnline = () => {
      setNetworkState("reconnecting");
      if (boardSocket.connected) joinBoard();
      else boardSocket.connect();
    };
    const handleOffline = () => setNetworkState("offline");

    boardSocket.on("connect", handleConnect);
    boardSocket.on("disconnect", handleDisconnect);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    boardSocket.on(SOCKET_EVENTS.BOARD_CHANGED, refreshBoardQueries);
    boardSocket.on(SOCKET_EVENTS.BOARD_PRESENCE, updatePresence);
    boardSocket.on(SOCKET_EVENTS.BOARD_MUTATION_APPLIED, applyBoardMutation);
    boardSocket.on(SOCKET_EVENTS.BOARD_VOTES_UPDATED, applyBoardVotes);
    boardSocket.on(SOCKET_EVENTS.BOARD_PREVIEW, applyBoardPreview);
    boardSocket.on(SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE, applyNoteCollaboration);
    if (boardSocket.connected) joinBoard();
    else boardSocket.connect();

    return () => {
      sendPresenceStatusRef.current = () => undefined;
      boardSocket.off("connect", handleConnect);
      boardSocket.off("disconnect", handleDisconnect);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      boardSocket.off(SOCKET_EVENTS.BOARD_CHANGED, refreshBoardQueries);
      boardSocket.off(SOCKET_EVENTS.BOARD_PRESENCE, updatePresence);
      boardSocket.off(SOCKET_EVENTS.BOARD_MUTATION_APPLIED, applyBoardMutation);
      boardSocket.off(SOCKET_EVENTS.BOARD_VOTES_UPDATED, applyBoardVotes);
      boardSocket.off(SOCKET_EVENTS.BOARD_PREVIEW, applyBoardPreview);
      boardSocket.off(SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE, applyNoteCollaboration);
      boardSocket.emit(SOCKET_EVENTS.BOARD_LEAVE, slateId);
      boardSocket.disconnect();
    };
  }, [
    actorId,
    applyBoardMutation,
    applyBoardVotes,
    applyBoardPreview,
    applyNoteCollaboration,
    refreshBoardQueries,
    slateId,
    updatePresence,
  ]);

  return presence;
}

async function syncQueuedBoardMutations(slateId: string, actorId: string) {
  const store = useBoardStore.getState();
  store.beginSyncOperation();
  try {
    const savedNodes = await flushQueuedBoardChanges(slateId, actorId);
    for (const node of savedNodes) {
      useBoardStore.getState().setNodeServerVersion(node.id, node.version, node.updatedAt);
      useBoardStore.getState().markNodeSaved(node.id);
    }
    await flushQueuedBoardEdgeChanges(slateId, actorId);
    for (const edgeId of Object.keys(useBoardStore.getState().pendingEdgeSnapshots)) {
      useBoardStore.getState().clearPendingEdgeSnapshot(edgeId);
    }
    store.setHasQueuedChanges(false);
  } catch {
    // Failed mutations remain queued with their original mutation IDs for the next reconnect.
    store.setHasQueuedChanges(true);
  } finally {
    store.finishSyncOperation();
  }
}
