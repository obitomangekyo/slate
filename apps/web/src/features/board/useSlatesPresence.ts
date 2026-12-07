import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SlatePresence } from "#/lib/board-socket";
import { boardSocket, SOCKET_EVENTS } from "#/lib/board-socket";

// Subscribe to visible slate rosters without counting the home page as board activity.
export function useSlatesPresence(slateIds: string[]) {
  const queryClient = useQueryClient();
  const [presenceBySlate, setPresenceBySlate] = useState<Record<string, SlatePresence["users"]>>(
    {},
  );
  const desiredIds = useMemo(() => [...new Set(slateIds)], [slateIds]);
  const desiredIdsRef = useRef(desiredIds);
  const joinedIdsRef = useRef(new Set<string>());

  const syncJoinedSlates = useCallback(() => {
    const desired = new Set(desiredIdsRef.current);
    for (const slateId of joinedIdsRef.current) {
      if (desired.has(slateId)) continue;
      joinedIdsRef.current.delete(slateId);
      boardSocket.emit(SOCKET_EVENTS.BOARD_UNWATCH, slateId);
      setPresenceBySlate((current) => {
        const next = { ...current };
        delete next[slateId];
        return next;
      });
    }
    for (const slateId of desired) {
      if (joinedIdsRef.current.has(slateId)) continue;
      joinedIdsRef.current.add(slateId);
      boardSocket.emit(SOCKET_EVENTS.BOARD_WATCH, slateId, (result) => {
        if (result.ok) return;
        joinedIdsRef.current.delete(slateId);
      });
    }
  }, []);

  const handlePresence = useCallback((presence: SlatePresence) => {
    setPresenceBySlate((current) => ({ ...current, [presence.slateId]: presence.users }));
  }, []);
  const handleDisconnect = useCallback(() => {
    joinedIdsRef.current.clear();
    setPresenceBySlate({});
  }, []);
  const handleBoardChanged = useCallback(
    ({ slateId }: { slateId: string }) => {
      if (!desiredIdsRef.current.includes(slateId)) return;
      queryClient.invalidateQueries({ queryKey: ["slates", "pages"] });
    },
    [queryClient],
  );

  useEffect(() => {
    boardSocket.on("connect", syncJoinedSlates);
    boardSocket.on("disconnect", handleDisconnect);
    boardSocket.on(SOCKET_EVENTS.BOARD_PRESENCE, handlePresence);
    boardSocket.on(SOCKET_EVENTS.BOARD_CHANGED, handleBoardChanged);
    if (boardSocket.connected) syncJoinedSlates();
    else if (desiredIdsRef.current.length > 0) boardSocket.connect();
    const joinedIds = joinedIdsRef.current;

    return () => {
      boardSocket.off("connect", syncJoinedSlates);
      boardSocket.off("disconnect", handleDisconnect);
      boardSocket.off(SOCKET_EVENTS.BOARD_PRESENCE, handlePresence);
      boardSocket.off(SOCKET_EVENTS.BOARD_CHANGED, handleBoardChanged);
      for (const slateId of joinedIds) boardSocket.emit(SOCKET_EVENTS.BOARD_UNWATCH, slateId);
      joinedIds.clear();
      boardSocket.disconnect();
    };
  }, [handleBoardChanged, handleDisconnect, handlePresence, syncJoinedSlates]);

  useEffect(() => {
    desiredIdsRef.current = desiredIds;
    if (boardSocket.connected) syncJoinedSlates();
    else if (desiredIds.length > 0) boardSocket.connect();
  }, [desiredIds, syncJoinedSlates]);

  return presenceBySlate;
}
