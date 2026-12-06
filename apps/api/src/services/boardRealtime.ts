import type { Server as HttpServer } from "node:http";
import { BoardMutationSchema, DimensionsSchema, PointSchema } from "@slate/shared";
import { Server } from "socket.io";
import { z } from "zod";
import { env } from "#/env";
import { ACCESS_COOKIE_NAME, verifyAccessToken } from "#/lib/auth";
import { SlateModel } from "#/models/slate";
import { applyBoardMutationOnSlate } from "#/services/boardMutation";
import { stepBoardHistory } from "#/services/boardUndo";

interface BoardClientEvents {
  "board:join": (
    slateId: string,
    acknowledge: (result: { ok: boolean; message?: string }) => void,
  ) => void;
  "board:leave": (slateId: string) => void;
  "board:watch": (
    slateId: string,
    acknowledge: (result: { ok: boolean; message?: string }) => void,
  ) => void;
  "board:unwatch": (slateId: string) => void;
  "board:history:step": (
    request: { slateId: string; direction: "undo" | "redo" },
    acknowledge: (result: BoardHistoryAcknowledgement) => void,
  ) => void;
  "board:mutation": (
    request: { slateId: string; mutation: unknown },
    acknowledge: (result: BoardMutationAcknowledgement) => void,
  ) => void;
  "board:preview": (preview: BoardPreview) => void;
  "board:presence:update": (update: { slateId: string; status: SlatePresenceStatus }) => void;
}

interface BoardServerEvents {
  "board:changed": (message: { slateId: string; refreshBoard?: boolean }) => void;
  "board:mutation:applied": (message: {
    slateId: string;
    mutationId: string;
    node?: unknown;
    edge?: unknown | null;
    deletedNodeId?: string;
    deletedEdgeId?: string;
  }) => void;
  "board:preview": (preview: BoardPreview) => void;
  "board:presence": (presence: SlatePresence) => void;
}

interface BoardSocketData {
  userId: string | null;
  userName: string | null;
  presenceStatus: SlatePresenceStatus;
  joinedSlateIds: string[];
  editorSlateIds: string[];
}

type SlatePresenceStatus = "active" | "away";

interface SlatePresence {
  slateId: string;
  users: Array<{ userId: string; name: string; status: SlatePresenceStatus }>;
}

const PresenceUpdateSchema = z.object({
  slateId: z.string().min(1),
  status: z.enum(["active", "away"]),
});

const BoardPreviewSchema = z
  .object({
    slateId: z.string(),
    nodeId: z.string(),
    position: PointSchema.optional(),
    dimensions: DimensionsSchema.optional(),
  })
  .refine((preview) => preview.position || preview.dimensions);
type BoardPreview = z.infer<typeof BoardPreviewSchema>;

type BoardHistoryAcknowledgement =
  | {
      ok: true;
      result: Awaited<ReturnType<typeof stepBoardHistory>> | { kind: "empty"; message: string };
    }
  | { ok: false; message: string };

type BoardMutationAcknowledgement =
  | { ok: true; result: Awaited<ReturnType<typeof applyBoardMutationOnSlate>> }
  | { ok: false; status: number; message: string };

let boardIo: Server<BoardClientEvents, BoardServerEvents, object, BoardSocketData> | null = null;

// Attach the board's live channel to the same HTTP server as the REST API.
export function attachBoardRealtime(httpServer: HttpServer) {
  boardIo = new Server<BoardClientEvents, BoardServerEvents, object, BoardSocketData>(httpServer, {
    cors: { origin: env.CORS_ORIGINS, credentials: true },
  });

  // A valid login cookie identifies the collaborator; public boards still allow guest viewers.
  boardIo.use(async (socket, next) => {
    try {
      const cookieHeader = socket.request.headers.cookie ?? "";
      const accessCookie = cookieHeader
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${ACCESS_COOKIE_NAME}=`));
      const token = accessCookie?.slice(ACCESS_COOKIE_NAME.length + 1);
      const user = token ? await verifyAccessToken(decodeURIComponent(token)) : null;
      socket.data.userId = user?.id ?? null;
      socket.data.userName = user?.name ?? null;
      socket.data.presenceStatus = "active";
      socket.data.joinedSlateIds = [];
      socket.data.editorSlateIds = [];
      next();
    } catch (error) {
      next(error instanceof Error ? error : new Error("Socket authentication failed."));
    }
  });

  boardIo.on("connection", (socket) => {
    socket.on("board:presence:update", (input) => {
      const update = PresenceUpdateSchema.safeParse(input);
      if (!update.success || !socket.data.joinedSlateIds.includes(update.data.slateId)) return;
      if (socket.data.presenceStatus === update.data.status) return;

      socket.data.presenceStatus = update.data.status;
      publishBoardPresence(update.data.slateId);
    });

    socket.on("board:join", async (slateId, acknowledge) => {
      try {
        const slate = await SlateModel.findById(slateId)
          .select("ownerId collaborators isPublic")
          .lean();
        if (!slate) return acknowledge({ ok: false, message: "Board not found." });
        const userId = socket.data.userId;
        const canView =
          (slate.isPublic ?? true) ||
          slate.ownerId === userId ||
          slate.collaborators.some((person) => person.userId === userId);
        if (!canView) return acknowledge({ ok: false, message: "You cannot view this board." });

        const canEdit = Boolean(
          slate.ownerId === userId ||
            slate.collaborators.some(
              (person) => person.userId === userId && person.role === "editor",
            ),
        );
        if (!socket.data.joinedSlateIds.includes(slateId)) {
          socket.data.joinedSlateIds = [...socket.data.joinedSlateIds, slateId];
          await socket.join(boardRoom(slateId));
          await socket.join(presenceRoom(slateId));
        }
        if (canEdit && !socket.data.editorSlateIds.includes(slateId)) {
          socket.data.editorSlateIds = [...socket.data.editorSlateIds, slateId];
        }
        await publishBoardPresence(slateId);
        acknowledge({ ok: true });
      } catch {
        acknowledge({ ok: false, message: "Could not join this board." });
      }
    });

    socket.on("board:leave", (slateId) => {
      socket.leave(boardRoom(slateId));
      socket.leave(presenceRoom(slateId));
      socket.data.joinedSlateIds = socket.data.joinedSlateIds.filter((id) => id !== slateId);
      socket.data.editorSlateIds = socket.data.editorSlateIds.filter((id) => id !== slateId);
      publishBoardPresence(slateId);
    });

    // Home cards watch the roster without making their viewer count as being in each slate.
    socket.on("board:watch", async (slateId, acknowledge) => {
      try {
        const slate = await SlateModel.findById(slateId)
          .select("ownerId collaborators isPublic")
          .lean();
        if (!slate) return acknowledge({ ok: false, message: "Board not found." });
        const userId = socket.data.userId;
        const canView =
          (slate.isPublic ?? true) ||
          slate.ownerId === userId ||
          slate.collaborators.some((person) => person.userId === userId);
        if (!canView) return acknowledge({ ok: false, message: "You cannot view this board." });

        await socket.join(presenceRoom(slateId));
        await publishBoardPresence(slateId);
        acknowledge({ ok: true });
      } catch {
        acknowledge({ ok: false, message: "Could not watch this board." });
      }
    });

    socket.on("board:unwatch", (slateId) => {
      if (socket.data.joinedSlateIds.includes(slateId)) return;
      socket.leave(presenceRoom(slateId));
    });

    socket.on("board:preview", (input) => {
      const preview = BoardPreviewSchema.safeParse(input);
      if (
        !preview.success ||
        !socket.data.joinedSlateIds.includes(preview.data.slateId) ||
        !socket.data.editorSlateIds.includes(preview.data.slateId)
      )
        return;
      socket.to(boardRoom(preview.data.slateId)).emit("board:preview", preview.data);
    });

    socket.on("board:mutation", async (request, acknowledge) => {
      try {
        // Only clients already in this board room may save through its live connection.
        if (!socket.data.joinedSlateIds.includes(request.slateId)) {
          acknowledge({
            ok: false,
            status: 503,
            message: "The board connection is still joining.",
          });
          return;
        }
        const userId = socket.data.userId;
        const userName = socket.data.userName;
        if (!userId || !userName || !socket.data.editorSlateIds.includes(request.slateId)) {
          acknowledge({
            ok: false,
            status: 403,
            message: "Editor permissions are required to save changes.",
          });
          return;
        }
        const mutation = BoardMutationSchema.parse(request.mutation);
        const result = await applyBoardMutationOnSlate(request.slateId, mutation, {
          id: userId,
          name: userName,
        });
        acknowledge({ ok: true, result });
      } catch (error) {
        const status =
          typeof error === "object" &&
          error !== null &&
          "status" in error &&
          typeof error.status === "number"
            ? error.status
            : typeof error === "object" && error !== null && "issues" in error
              ? 400
              : 500;
        acknowledge({
          ok: false,
          status,
          message: error instanceof Error ? error.message : "Could not save this board change.",
        });
      }
    });

    socket.on("board:history:step", async ({ slateId, direction }, acknowledge) => {
      try {
        if (!socket.data.joinedSlateIds.includes(slateId)) {
          acknowledge({ ok: false, message: "Join this board before changing its history." });
          return;
        }
        const userId = socket.data.userId;
        const userName = socket.data.userName;
        if (!userId || !userName) {
          acknowledge({ ok: false, message: "Sign in to change board history." });
          return;
        }
        const slate = await SlateModel.findById(slateId).select("ownerId collaborators").lean();
        const canEdit = Boolean(
          slate &&
            (slate.ownerId === userId ||
              slate.collaborators.some(
                (person) => person.userId === userId && person.role === "editor",
              )),
        );
        if (!canEdit) {
          acknowledge({ ok: false, message: "Editor permissions are required to change history." });
          return;
        }
        const result = await stepBoardHistory(slateId, direction, { id: userId, name: userName });
        if (result) await publishBoardChanged(slateId);
        acknowledge({
          ok: true,
          result: result ?? { kind: "empty", message: `Nothing to ${direction}.` },
        });
      } catch (error) {
        acknowledge({
          ok: false,
          message: error instanceof Error ? error.message : "Could not change board history.",
        });
      }
    });

    socket.on("disconnect", () => {
      const joinedSlateIds = [...socket.data.joinedSlateIds];
      socket.data.joinedSlateIds = [];
      socket.data.editorSlateIds = [];
      for (const slateId of joinedSlateIds) publishBoardPresence(slateId);
    });
  });

  return boardIo;
}

// Save the board's activity time before notifying clients so lists sort by actual board work.
export async function publishBoardChanged(slateId: string) {
  await SlateModel.updateOne({ _id: slateId }, { $set: { updatedAt: new Date() } });
  boardIo?.to(presenceRoom(slateId)).emit("board:changed", { slateId });
}

export async function publishBoardMutation(
  slateId: string,
  mutation: {
    mutationId: string;
    node?: unknown;
    edge?: unknown | null;
    deletedNodeId?: string;
    deletedEdgeId?: string;
  },
) {
  await SlateModel.updateOne({ _id: slateId }, { $set: { updatedAt: new Date() } });
  // Send the changed note or line itself, so open boards update without a full reload.
  boardIo?.to(boardRoom(slateId)).emit("board:mutation:applied", { slateId, ...mutation });
  // Still refresh board lists and activity, but do not make every open board fetch a snapshot.
  boardIo?.to(presenceRoom(slateId)).emit("board:changed", { slateId, refreshBoard: false });
}

export async function syncCollaboratorEditorAccess(
  slateId: string,
  userId: string,
  role: "editor" | "viewer",
) {
  if (!boardIo) return;
  const sockets = await boardIo.in(boardRoom(slateId)).fetchSockets();
  for (const socket of sockets) {
    if (socket.data.userId !== userId) continue;
    const editorSlateIds = socket.data.editorSlateIds.filter((id) => id !== slateId);
    if (role === "editor") editorSlateIds.push(slateId);
    socket.data.editorSlateIds = editorSlateIds;
  }
}

async function publishBoardPresence(slateId: string) {
  if (!boardIo) return;
  const sockets = await boardIo.in(boardRoom(slateId)).fetchSockets();
  const usersById = new Map<
    string,
    { userId: string; name: string; status: SlatePresenceStatus }
  >();
  for (const socket of sockets) {
    if (socket.data.userId && socket.data.userName) {
      const current = usersById.get(socket.data.userId);
      if (!current || (current.status === "away" && socket.data.presenceStatus === "active")) {
        usersById.set(socket.data.userId, {
          userId: socket.data.userId,
          name: socket.data.userName,
          status: socket.data.presenceStatus,
        });
      }
    }
  }
  const presence = { slateId, users: [...usersById.values()] };
  // Public board visitors only receive names when they are signed in.
  const watchers = await boardIo.in(presenceRoom(slateId)).fetchSockets();
  for (const socket of watchers) {
    if (socket.data.userId) socket.emit("board:presence", presence);
  }
}

function boardRoom(slateId: string) {
  return `board:${slateId}`;
}

function presenceRoom(slateId: string) {
  return `board-presence:${slateId}`;
}
