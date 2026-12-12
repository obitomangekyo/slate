import type {
  ClientToServerEvents,
  ServerToClientEvents,
  SlateMutationResult,
} from "@slate/shared";
import { io, type Socket } from "socket.io-client";

export type {
  SlateChangedMessage,
  SlateHistoryAcknowledgement,
  SlateMutationAcknowledgement,
  SlatePresence,
  SlatePresenceStatus,
  SlatePreview,
} from "@slate/shared";
export { SOCKET_EVENTS } from "@slate/shared";
export type SlateMutationApplied = SlateMutationResult & { slateId: string };

// One reconnecting socket is shared by the slate, history panel, and offline-save queue.
export const slateSocket: Socket<ServerToClientEvents, ClientToServerEvents> = io({
  path: "/socket.io",
  autoConnect: false,
  withCredentials: true,
});
