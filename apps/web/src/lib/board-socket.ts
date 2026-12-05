import type { BoardUndoResult, Dimensions, Point } from "@slate/shared";
import { io, type Socket } from "socket.io-client";

export interface BoardChangedMessage {
  slateId: string;
}

export interface BoardPreview {
  slateId: string;
  nodeId: string;
  position?: Point;
  dimensions?: Dimensions;
}

export interface SlatePresence {
  slateId: string;
  users: Array<{ userId: string; name: string; status: SlatePresenceStatus }>;
}

export type SlatePresenceStatus = "active" | "away";

interface BoardClientEvents {
  "board:join": (slateId: string, acknowledge: (result: { ok: boolean }) => void) => void;
  "board:leave": (slateId: string) => void;
  "board:watch": (slateId: string, acknowledge: (result: { ok: boolean }) => void) => void;
  "board:unwatch": (slateId: string) => void;
  "board:history:step": (
    request: { slateId: string; direction: "undo" | "redo" },
    acknowledge: (result: BoardHistoryAcknowledgement) => void,
  ) => void;
  "board:preview": (preview: BoardPreview) => void;
  "board:presence:update": (update: { slateId: string; status: SlatePresenceStatus }) => void;
}

interface BoardServerEvents {
  "board:changed": (message: BoardChangedMessage) => void;
  "board:preview": (preview: BoardPreview) => void;
  "board:presence": (presence: SlatePresence) => void;
}

export type BoardHistoryAcknowledgement =
  | { ok: true; result: BoardUndoResult | { kind: "empty"; message: string } }
  | { ok: false; message: string };

// One reconnecting socket is shared by the board, history panel, and offline-save queue.
export const boardSocket: Socket<BoardServerEvents, BoardClientEvents> = io({
  path: "/socket.io",
  autoConnect: false,
  withCredentials: true,
});
