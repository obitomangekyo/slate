import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { useIdle } from "react-use";
import { useBoardStore } from "#/features/board/useBoardStore";
import { flushQueuedBoardChanges, flushQueuedBoardEdgeChanges } from "#/lib/board-cache";
import {
  type BoardMutationApplied,
  type BoardPreview,
  boardSocket,
  type SlatePresenceStatus,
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

  useEffect(() => {
    let isJoined = false;
    let currentPresenceStatus: SlatePresenceStatus | null = null;
    const sendPresenceStatus = (status: SlatePresenceStatus) => {
      if (!isJoined || !boardSocket.connected || currentPresenceStatus === status) return;
      currentPresenceStatus = status;
      boardSocket.emit("board:presence:update", { slateId, status });
    };
    sendPresenceStatusRef.current = sendPresenceStatus;
    const handleDisconnect = () => {
      isJoined = false;
      currentPresenceStatus = null;
    };

    const joinBoard = () => {
      isJoined = false;
      boardSocket.emit("board:join", slateId, (result) => {
        if (!result.ok) return;
        isJoined = true;
        sendPresenceStatus(isIdleRef.current ? "away" : "active");
        // Replay saved work only after the server has let this client into the board room.
        if (actorId) void syncQueuedBoardMutations(slateId, actorId);
      });
    };

    boardSocket.on("connect", joinBoard);
    boardSocket.on("disconnect", handleDisconnect);
    boardSocket.on("board:changed", refreshBoardQueries);
    boardSocket.on("board:mutation:applied", applyBoardMutation);
    boardSocket.on("board:preview", applyBoardPreview);
    if (boardSocket.connected) joinBoard();
    else boardSocket.connect();

    return () => {
      sendPresenceStatusRef.current = () => undefined;
      boardSocket.off("connect", joinBoard);
      boardSocket.off("disconnect", handleDisconnect);
      boardSocket.off("board:changed", refreshBoardQueries);
      boardSocket.off("board:mutation:applied", applyBoardMutation);
      boardSocket.off("board:preview", applyBoardPreview);
      boardSocket.emit("board:leave", slateId);
      boardSocket.disconnect();
    };
  }, [actorId, applyBoardMutation, applyBoardPreview, refreshBoardQueries, slateId]);
}

async function syncQueuedBoardMutations(slateId: string, actorId: string) {
  try {
    const savedNodes = await flushQueuedBoardChanges(slateId, actorId);
    for (const node of savedNodes) {
      useBoardStore.getState().setNodeServerVersion(node.id, node.version, node.updatedAt);
      useBoardStore.getState().markNodeSaved(node.id);
    }
    await flushQueuedBoardEdgeChanges(slateId, actorId);
  } catch {
    // Failed mutations remain queued with their original mutation IDs for the next reconnect.
  }
}
