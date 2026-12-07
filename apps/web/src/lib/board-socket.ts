import type {
  BoardMutationResult,
  ClientToServerEvents,
  ServerToClientEvents,
} from "@slate/shared";
import { io, type Socket } from "socket.io-client";

export type {
  BoardChangedMessage,
  BoardHistoryAcknowledgement,
  BoardMutationAcknowledgement,
  BoardPresence,
  BoardPreview,
  SlatePresenceStatus,
} from "@slate/shared";
export { SOCKET_EVENTS } from "@slate/shared";
export type BoardMutationApplied = BoardMutationResult & { slateId: string };
export type { BoardPresence as SlatePresence } from "@slate/shared";

// One reconnecting socket is shared by the board, history panel, and offline-save queue.
export const boardSocket: Socket<ServerToClientEvents, ClientToServerEvents> = io({
  path: "/socket.io",
  autoConnect: false,
  withCredentials: true,
});
