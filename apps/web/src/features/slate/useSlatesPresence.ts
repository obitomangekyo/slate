import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SlatePresence } from "#/lib/slate-socket";
import { SOCKET_EVENTS, slateSocket } from "#/lib/slate-socket";

// Subscribe to visible slate rosters without counting the home page as slate activity.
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
      slateSocket.emit(SOCKET_EVENTS.SLATE_UNWATCH, slateId);
      setPresenceBySlate((current) => {
        const next = { ...current };
        delete next[slateId];
        return next;
      });
    }
    for (const slateId of desired) {
      if (joinedIdsRef.current.has(slateId)) continue;
      joinedIdsRef.current.add(slateId);
      slateSocket.emit(SOCKET_EVENTS.SLATE_WATCH, slateId, (result) => {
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
  const handleSlateChanged = useCallback(
    ({ slateId }: { slateId: string }) => {
      if (!desiredIdsRef.current.includes(slateId)) return;
      queryClient.invalidateQueries({ queryKey: ["slates", "pages"] });
    },
    [queryClient],
  );

  useEffect(() => {
    slateSocket.on("connect", syncJoinedSlates);
    slateSocket.on("disconnect", handleDisconnect);
    slateSocket.on(SOCKET_EVENTS.SLATE_PRESENCE, handlePresence);
    slateSocket.on(SOCKET_EVENTS.SLATE_CHANGED, handleSlateChanged);
    if (slateSocket.connected) syncJoinedSlates();
    else if (desiredIdsRef.current.length > 0) slateSocket.connect();
    const joinedIds = joinedIdsRef.current;

    return () => {
      slateSocket.off("connect", syncJoinedSlates);
      slateSocket.off("disconnect", handleDisconnect);
      slateSocket.off(SOCKET_EVENTS.SLATE_PRESENCE, handlePresence);
      slateSocket.off(SOCKET_EVENTS.SLATE_CHANGED, handleSlateChanged);
      for (const slateId of joinedIds) slateSocket.emit(SOCKET_EVENTS.SLATE_UNWATCH, slateId);
      joinedIds.clear();
      slateSocket.disconnect();
    };
  }, [handleSlateChanged, handleDisconnect, handlePresence, syncJoinedSlates]);

  useEffect(() => {
    desiredIdsRef.current = desiredIds;
    if (slateSocket.connected) syncJoinedSlates();
    else if (desiredIds.length > 0) slateSocket.connect();
  }, [desiredIds, syncJoinedSlates]);

  return presenceBySlate;
}
