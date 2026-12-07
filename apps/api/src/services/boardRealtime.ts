import type { Server as HttpServer } from "node:http";
import {
  BoardMutationSchema,
  DimensionsSchema,
  MAX_NOTE_CONTENT_LENGTH,
  PointSchema,
} from "@slate/shared";
import { createAdapter } from "@socket.io/redis-adapter";
import { createClient } from "redis";
import { Server } from "socket.io";
import { z } from "zod";
import { env } from "#/env";
import { ACCESS_COOKIE_NAME, verifyAccessToken } from "#/lib/auth";
import { CanvasNodeModel } from "#/models/node";
import { SlateModel } from "#/models/slate";
import { applyBoardMutationOnSlate } from "#/services/boardMutation";
import { stepBoardHistory } from "#/services/boardUndo";
import {
  applyNoteCollaborationUpdate,
  loadNoteCollaborationState,
} from "#/services/noteCollaboration";
import { logger } from "#/utils/logger";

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

interface BoardSocketData {
  userId: string | null;
  userName: string | null;
  presenceStatus: SlatePresenceStatus;
  joinedSlateIds: string[];
  editorSlateIds: string[];
  collaborationSeedNodeIds: string[];
  collaborationPendingNodeIds: string[];
  collaborationSeedReleaseRequestedNodeIds: string[];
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
const BoardCursorSchema = z.object({ slateId: z.string(), position: PointSchema.nullable() });
const COLLABORATION_SEED_LEASE_MS = 15_000;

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
export async function attachBoardRealtime(httpServer: HttpServer) {
  const redisPublisher = createClient({ url: env.REDIS_URL });
  const redisSubscriber = redisPublisher.duplicate();
  redisPublisher.on("error", (error) => logger.error({ err: error }, "Redis publisher error"));
  redisSubscriber.on("error", (error) => logger.error({ err: error }, "Redis subscriber error"));
  try {
    await Promise.all([connectRedis(redisPublisher), connectRedis(redisSubscriber)]);
  } catch (error) {
    redisPublisher.destroy();
    redisSubscriber.destroy();
    throw error;
  }

  boardIo = new Server<BoardClientEvents, BoardServerEvents, object, BoardSocketData>(httpServer, {
    cors: { origin: env.CORS_ORIGINS, credentials: true },
  });
  boardIo.adapter(createAdapter(redisPublisher, redisSubscriber));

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
      socket.data.collaborationSeedNodeIds = [];
      socket.data.collaborationPendingNodeIds = [];
      socket.data.collaborationSeedReleaseRequestedNodeIds = [];
      next();
    } catch (error) {
      next(error instanceof Error ? error : new Error("Socket authentication failed."));
    }
  });

  boardIo.on("connection", (socket) => {
    socket.on("board:cursor", (input) => {
      const cursor = BoardCursorSchema.safeParse(input);
      if (!cursor.success || !socket.data.joinedSlateIds.includes(cursor.data.slateId)) return;
      socket.to(boardRoom(cursor.data.slateId)).emit("board:cursor", {
        ...cursor.data,
        userId: socket.data.userId ?? socket.id,
        name: socket.data.userName ?? "Guest",
      });
    });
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
      if (socket.data.joinedSlateIds.includes(slateId))
        socket.to(boardRoom(slateId)).emit("board:cursor", {
          slateId,
          userId: socket.data.userId ?? socket.id,
          name: socket.data.userName ?? "Guest",
          position: null,
        });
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

    socket.on("note:collaboration:join", async ({ slateId, nodeId }, acknowledge) => {
      try {
        if (!socket.data.joinedSlateIds.includes(slateId)) {
          acknowledge({ ok: false, message: "Join this board before opening a shared note." });
          return;
        }
        if (!socket.data.editorSlateIds.includes(slateId)) {
          acknowledge({ ok: false, message: "Editor access is required to open a shared note." });
          return;
        }
        const node = await CanvasNodeModel.findOne({ _id: nodeId, slateId })
          .select("collaborationState collaborationSeedOwner collaborationSeedAt")
          .lean();
        if (!node) {
          acknowledge({ ok: false, message: "Note not found." });
          return;
        }
        const existingState = await loadNoteCollaborationState(slateId, nodeId);
        if (existingState) {
          acknowledge({ ok: true, state: existingState });
          return;
        }
        // Only one editor seeds legacy HTML into Yjs; other editors wait for that
        // initial update instead of inserting duplicate copies into the CRDT.
        const staleBefore = new Date(Date.now() - COLLABORATION_SEED_LEASE_MS);
        const claim = await CanvasNodeModel.findOneAndUpdate(
          {
            _id: nodeId,
            slateId,
            collaborationState: null,
            $or: [
              { collaborationSeedOwner: null },
              { collaborationSeedAt: { $lt: staleBefore } },
              { collaborationSeedAt: null },
            ],
          },
          { $set: { collaborationSeedOwner: socket.id, collaborationSeedAt: new Date() } },
          { returnDocument: "after" },
        )
          .select("_id")
          .lean();
        if (claim && node.collaborationSeedOwner && node.collaborationSeedOwner !== socket.id) {
          const previousOwner = boardIo?.sockets.sockets.get(node.collaborationSeedOwner);
          if (previousOwner) {
            const seedKey = `${slateId}:${nodeId}`;
            previousOwner.data.collaborationSeedNodeIds =
              previousOwner.data.collaborationSeedNodeIds.filter((id) => id !== seedKey);
            previousOwner.emit("note:collaboration:seed:released", { slateId, nodeId });
          }
        }
        const latestState = await loadNoteCollaborationState(slateId, nodeId);
        const shouldSeed = Boolean(claim && socket.data.editorSlateIds.includes(slateId));
        if (shouldSeed) {
          socket.data.collaborationSeedNodeIds = [
            ...socket.data.collaborationSeedNodeIds,
            `${slateId}:${nodeId}`,
          ];
        }
        acknowledge({
          ok: true,
          state: latestState,
          shouldSeed,
          waiting: !latestState && !shouldSeed,
        });
      } catch {
        acknowledge({ ok: false, message: "Could not open shared note." });
      }
    });

    socket.on("note:collaboration:update", async (request, acknowledge) => {
      const parsed = NoteCollaborationUpdateSchema.safeParse(request);
      if (
        !parsed.success ||
        !socket.data.joinedSlateIds.includes(parsed.data.slateId) ||
        !socket.data.editorSlateIds.includes(parsed.data.slateId)
      ) {
        acknowledge({ ok: false, message: "Editor access is required to sync this note." });
        return;
      }
      const seedKey = `${parsed.data.slateId}:${parsed.data.nodeId}`;
      // The note editor can blur while Mongo is still applying this update.
      // Keep its seed lease until the update handler has finished so a concurrent
      // leave cannot make this same socket look like a non-seeder mid-request.
      socket.data.collaborationPendingNodeIds = [
        ...socket.data.collaborationPendingNodeIds,
        seedKey,
      ];
      try {
        let nodeState = await loadNoteCollaborationState(parsed.data.slateId, parsed.data.nodeId);
        let ownsSeedLease = socket.data.collaborationSeedNodeIds.includes(seedKey);
        if (!nodeState && !ownsSeedLease) {
          // The initial join can be interrupted before its seed lease reaches the
          // update handler. Updates carry a full Yjs state, so atomically claim an
          // empty or expired lease here and recover instead of rejecting every
          // subsequent edit forever.
          const staleBefore = new Date(Date.now() - COLLABORATION_SEED_LEASE_MS);
          const claim = await CanvasNodeModel.findOneAndUpdate(
            {
              _id: parsed.data.nodeId,
              slateId: parsed.data.slateId,
              collaborationState: null,
              $or: [
                { collaborationSeedOwner: null },
                { collaborationSeedAt: { $lt: staleBefore } },
                { collaborationSeedAt: null },
              ],
            },
            {
              $set: { collaborationSeedOwner: socket.id, collaborationSeedAt: new Date() },
            },
            { returnDocument: "after" },
          )
            .select("_id")
            .lean();
          if (claim) {
            socket.data.collaborationSeedNodeIds = [
              ...socket.data.collaborationSeedNodeIds,
              seedKey,
            ];
            ownsSeedLease = true;
          } else {
            // Another initializer may have committed while the lease claim was
            // racing. Read again before asking this client to retry.
            nodeState = await loadNoteCollaborationState(parsed.data.slateId, parsed.data.nodeId);
            if (!nodeState) {
              const node = await CanvasNodeModel.findOne({
                _id: parsed.data.nodeId,
                slateId: parsed.data.slateId,
              })
                .select("collaborationSeedOwner")
                .lean();
              ownsSeedLease = node?.collaborationSeedOwner === socket.id;
              if (ownsSeedLease) {
                socket.data.collaborationSeedNodeIds = [
                  ...socket.data.collaborationSeedNodeIds,
                  seedKey,
                ];
              }
            }
          }
          if (!nodeState && !ownsSeedLease) {
            // Always acknowledge Socket.IO requests. Returning without an ack
            // leaves the client stuck until its timeout.
            logger.warn(
              {
                slateId: parsed.data.slateId,
                nodeId: parsed.data.nodeId,
                socketId: socket.id,
                seedOwner: socket.data.collaborationSeedNodeIds.includes(seedKey),
              },
              "Shared note update is waiting for its initializer",
            );
            acknowledge({ ok: false, message: "This note is still being initialized." });
            return;
          }
        }
        const mergedState = await applyNoteCollaborationUpdate({
          ...parsed.data,
          actorId: socket.data.userId ?? "",
        });
        socket.data.collaborationSeedNodeIds = socket.data.collaborationSeedNodeIds.filter(
          (id) => id !== seedKey,
        );
        await CanvasNodeModel.updateOne(
          { _id: parsed.data.nodeId, slateId: parsed.data.slateId },
          { $set: { collaborationSeedOwner: null, collaborationSeedAt: null } },
        );
        // Broadcast only after MongoDB accepts the CRDT update, so collaborators
        // never observe a change that the server has not durably merged.
        socket.to(boardRoom(parsed.data.slateId)).emit("note:collaboration:update", {
          ...parsed.data,
          update: new Uint8Array(mergedState),
        });
        acknowledge({ ok: true });
      } catch (error) {
        logger.error(
          { err: error, slateId: parsed.data.slateId, nodeId: parsed.data.nodeId },
          "Could not persist shared note update",
        );
        // The next reconnect sends the local Yjs state again; updates are idempotent.
        acknowledge({ ok: false, message: "Could not sync this note yet." });
      } finally {
        socket.data.collaborationPendingNodeIds = socket.data.collaborationPendingNodeIds.filter(
          (id) => id !== seedKey,
        );
        if (socket.data.collaborationSeedReleaseRequestedNodeIds.includes(seedKey)) {
          socket.data.collaborationSeedReleaseRequestedNodeIds =
            socket.data.collaborationSeedReleaseRequestedNodeIds.filter((id) => id !== seedKey);
          const result = await CanvasNodeModel.updateOne(
            {
              _id: parsed.data.nodeId,
              slateId: parsed.data.slateId,
              collaborationState: null,
              collaborationSeedOwner: socket.id,
            },
            { $set: { collaborationSeedOwner: null, collaborationSeedAt: null } },
          );
          if (result.modifiedCount) {
            boardIo?.to(boardRoom(parsed.data.slateId)).emit("note:collaboration:seed:released", {
              slateId: parsed.data.slateId,
              nodeId: parsed.data.nodeId,
            });
          }
        }
      }
    });

    socket.on("note:collaboration:leave", async ({ slateId, nodeId }) => {
      const key = `${slateId}:${nodeId}`;
      if (!socket.data.collaborationSeedNodeIds.includes(key)) return;
      if (socket.data.collaborationPendingNodeIds.includes(key)) {
        if (!socket.data.collaborationSeedReleaseRequestedNodeIds.includes(key)) {
          socket.data.collaborationSeedReleaseRequestedNodeIds = [
            ...socket.data.collaborationSeedReleaseRequestedNodeIds,
            key,
          ];
        }
        return;
      }
      socket.data.collaborationSeedNodeIds = socket.data.collaborationSeedNodeIds.filter(
        (id) => id !== key,
      );
      const result = await CanvasNodeModel.updateOne(
        {
          _id: nodeId,
          slateId,
          collaborationState: null,
          collaborationSeedOwner: socket.id,
        },
        { $set: { collaborationSeedOwner: null, collaborationSeedAt: null } },
      );
      if (result.modifiedCount) {
        boardIo?.to(boardRoom(slateId)).emit("note:collaboration:seed:released", {
          slateId,
          nodeId,
        });
      }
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

    socket.on("disconnect", async () => {
      const joinedSlateIds = [...socket.data.joinedSlateIds];
      for (const slateId of joinedSlateIds)
        socket.to(boardRoom(slateId)).emit("board:cursor", {
          slateId,
          userId: socket.data.userId ?? socket.id,
          name: socket.data.userName ?? "Guest",
          position: null,
        });
      socket.data.joinedSlateIds = [];
      socket.data.editorSlateIds = [];
      const releasedSeeds = await Promise.all(
        socket.data.collaborationSeedNodeIds.map(async (key) => {
          const [slateId, nodeId] = key.split(":");
          if (!slateId || !nodeId) return null;
          const result = await CanvasNodeModel.updateOne(
            {
              _id: nodeId,
              slateId,
              collaborationState: null,
              collaborationSeedOwner: socket.id,
            },
            { $set: { collaborationSeedOwner: null, collaborationSeedAt: null } },
          );
          return result.modifiedCount ? { slateId, nodeId } : null;
        }),
      );
      for (const releasedSeed of releasedSeeds) {
        if (releasedSeed) {
          boardIo?.to(boardRoom(releasedSeed.slateId)).emit("note:collaboration:seed:released", {
            slateId: releasedSeed.slateId,
            nodeId: releasedSeed.nodeId,
          });
        }
      }
      socket.data.collaborationSeedNodeIds = [];
      for (const slateId of joinedSlateIds) publishBoardPresence(slateId);
    });
  });

  const io = boardIo;
  return {
    close(callback: (error?: Error) => void) {
      io.close((error) => {
        Promise.allSettled([redisPublisher.quit(), redisSubscriber.quit()]).then(() =>
          callback(error),
        );
      });
    },
  };
}

async function connectRedis(client: ReturnType<typeof createClient>) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      client.connect(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Redis connection timed out.")), 5_000);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

const NoteCollaborationUpdateSchema = z.object({
  slateId: z.string().min(1),
  nodeId: z.string().regex(/^[a-f\d]{24}$/i),
  update: z.instanceof(Uint8Array),
  content: z.string().max(MAX_NOTE_CONTENT_LENGTH),
});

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
  try {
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
  } catch (error) {
    // Redis can disconnect while sockets are closing; presence is best effort
    // and must not crash the API during graceful shutdown or reconnect.
    logger.warn({ err: error, slateId }, "Could not publish board presence");
  }
}

function boardRoom(slateId: string) {
  return `board:${slateId}`;
}

function presenceRoom(slateId: string) {
  return `board-presence:${slateId}`;
}
