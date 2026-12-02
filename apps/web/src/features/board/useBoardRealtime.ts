import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { useBoardStore } from "#/features/board/useBoardStore";
import { flushQueuedBoardChanges } from "#/lib/board-cache";
import { type BoardPreview, boardSocket } from "#/lib/board-socket";

// Join one board room and refresh its server snapshots only when a collaborator changes something.
export function useBoardRealtime(slateId: string, actorId: string | null) {
  const queryClient = useQueryClient();
  const refreshBoardQueries = useCallback(
    ({ slateId: changedSlateId }: { slateId: string }) => {
      if (changedSlateId !== slateId) return;
      queryClient.invalidateQueries({ queryKey: ["slates", slateId] });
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

  useEffect(() => {
    const joinBoard = () => {
      boardSocket.emit("board:join", slateId, () => {});
      if (!actorId) return;
      flushQueuedBoardChanges(slateId, actorId)
        .then((savedNodes) => {
          for (const node of savedNodes) {
            useBoardStore.getState().setNodeServerVersion(node.id, node.version, node.updatedAt);
            useBoardStore.getState().markNodeSaved(node.id);
          }
        })
        .catch(() => {
          // Changes stay in IndexedDB until a later reconnect succeeds.
        });
    };

    boardSocket.on("connect", joinBoard);
    boardSocket.on("board:changed", refreshBoardQueries);
    boardSocket.on("board:preview", applyBoardPreview);
    if (boardSocket.connected) joinBoard();
    else boardSocket.connect();

    return () => {
      boardSocket.off("connect", joinBoard);
      boardSocket.off("board:changed", refreshBoardQueries);
      boardSocket.off("board:preview", applyBoardPreview);
      boardSocket.emit("board:leave", slateId);
      boardSocket.disconnect();
    };
  }, [actorId, applyBoardPreview, refreshBoardQueries, slateId]);
}
