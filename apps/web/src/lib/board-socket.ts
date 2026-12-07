import type { BoardMutation, BoardUndoResult, Dimensions, Point } from "@slate/shared";
import { io, type Socket } from "socket.io-client";

export interface BoardChangedMessage {
  slateId: string;
  refreshBoard?: boolean;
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
  "board:mutation": (
    request: { slateId: string; mutation: BoardMutation },
    acknowledge: (result: BoardMutationAcknowledgement) => void,
  ) => void;
  "board:preview": (preview: BoardPreview) => void;
  "board:cursor": (cursor: { slateId: string; position: { x: number; y: number } | null }) => void;
  "board:presence:update": (update: { slateId: string; status: SlatePresenceStatus }) => void;
  "note:collaboration:join": (
    request: { slateId: string; nodeId: string },
    acknowledge: (result: {
      ok: boolean;
      state?: Uint8Array | null;
      shouldSeed?: boolean;
      waiting?: boolean;
      message?: string;
    }) => void,
  ) => void;
  "note:collaboration:leave": (request: { slateId: string; nodeId: string }) => void;
  "note:collaboration:update": (
    request: {
      slateId: string;
      nodeId: string;
      update: Uint8Array;
      content: string;
    },
    acknowledge: (result: { ok: boolean; message?: string }) => void,
  ) => void;
}

interface BoardServerEvents {
  "board:changed": (message: BoardChangedMessage) => void;
  "board:mutation:applied": (message: BoardMutationApplied) => void;
  "board:preview": (preview: BoardPreview) => void;
  "board:cursor": (cursor: {
    slateId: string;
    userId: string;
    name: string;
    position: { x: number; y: number } | null;
  }) => void;
  "board:presence": (presence: SlatePresence) => void;
  "note:collaboration:update": (message: {
    slateId: string;
    nodeId: string;
    update: Uint8Array;
    content: string;
  }) => void;
  "note:collaboration:seed:released": (message: { slateId: string; nodeId: string }) => void;
}

export type BoardHistoryAcknowledgement =
  | { ok: true; result: BoardUndoResult | { kind: "empty"; message: string } }
  | { ok: false; message: string };

export type BoardMutationAcknowledgement =
  | {
      ok: true;
      result: {
        mutationId: string;
        node?: import("@slate/shared").CanvasNode;
        version?: number;
        updatedAt?: string;
        edge?: import("@slate/shared").CanvasEdge | null;
        deletedNodeId?: string;
        deletedEdgeId?: string;
      };
    }
  | { ok: false; status: number; message: string };

export type BoardMutationApplied = {
  slateId: string;
  mutationId: string;
  node?: import("@slate/shared").CanvasNode;
  edge?: import("@slate/shared").CanvasEdge | null;
  deletedNodeId?: string;
  deletedEdgeId?: string;
};

// One reconnecting socket is shared by the board, history panel, and offline-save queue.
export const boardSocket: Socket<BoardServerEvents, BoardClientEvents> = io({
  path: "/socket.io",
  autoConnect: false,
  withCredentials: true,
});
