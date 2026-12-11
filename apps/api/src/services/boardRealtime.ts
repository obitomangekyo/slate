import type { Server as HttpServer } from "node:http";
import {
  ackFailure,
  ackSuccess,
  BoardCursorPayloadSchema,
  BoardHistoryStepPayloadSchema,
  BoardJoinPayloadSchema,
  BoardMutationRequestSchema,
  type BoardMutationResult,
  BoardPresenceUpdateSchema,
  BoardPreviewSchema,
  BoardVoteRequestSchema,
  BoardWatchPayloadSchema,
  type ClientToServerEvents,
  NoteCollaborationJoinPayloadSchema,
  NoteCollaborationLeavePayloadSchema,
  NoteCollaborationUpdatePayloadSchema,
  type ServerToClientEvents,
  type SlatePresenceStatus,
  SOCKET_EVENTS,
} from "@slate/shared";
import { createAdapter } from "@socket.io/redis-adapter";
import { createClient } from "redis";
import { Server } from "socket.io";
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

interface BoardSocketData {
  userId: string | null;
  userName: string | null;
  userColor: string | null;
  presenceStatus: SlatePresenceStatus;
  joinedSlateIds: string[];
  editorSlateIds: string[];
  collaborationSeedNodeIds: string[];
  collaborationPendingNodeIds: string[];
  collaborationSeedReleaseRequestedNodeIds: string[];
  boardViewports: Record<
    string,
    {
      viewport: NonNullable<ReturnType<typeof BoardCursorPayloadSchema.parse>["viewport"]>;
      position: ReturnType<typeof BoardCursorPayloadSchema.parse>["position"];
    }
  >;
}

const COLLABORATION_SEED_LEASE_MS = 15_000;

let boardIo: Server<ClientToServerEvents, ServerToClientEvents, object, BoardSocketData> | null =
  null;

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

  boardIo = new Server<ClientToServerEvents, ServerToClientEvents, object, BoardSocketData>(
    httpServer,
    {
      cors: { origin: env.CORS_ORIGINS, credentials: true },
    },
  );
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
      socket.data.userColor = user?.color ?? null;
      socket.data.presenceStatus = "active";
      socket.data.joinedSlateIds = [];
      socket.data.editorSlateIds = [];
      socket.data.collaborationSeedNodeIds = [];
      socket.data.collaborationPendingNodeIds = [];
      socket.data.collaborationSeedReleaseRequestedNodeIds = [];
      socket.data.boardViewports = {};
      next();
    } catch (error) {
      next(error instanceof Error ? error : new Error("Socket authentication failed."));
    }
  });

  boardIo.on("connection", (socket) => {
    socket.on(SOCKET_EVENTS.BOARD_CURSOR, (input) => {
      const cursor = BoardCursorPayloadSchema.safeParse(input);
      if (!cursor.success || !socket.data.joinedSlateIds.includes(cursor.data.slateId)) return;
      if (cursor.data.viewport) {
        socket.data.boardViewports[cursor.data.slateId] = {
          viewport: cursor.data.viewport,
          position: cursor.data.position ?? null,
        };
      } else {
        delete socket.data.boardViewports[cursor.data.slateId];
      }
      socket.to(boardRoom(cursor.data.slateId)).emit(SOCKET_EVENTS.BOARD_CURSOR, {
        ...cursor.data,
        position: cursor.data.position ?? null,
        sessionId: socket.id,
        userId: socket.data.userId ?? socket.id,
        name: socket.data.userName ?? "Guest",
        color: socket.data.userColor ?? "#54776e",
      });
    });
    socket.on(SOCKET_EVENTS.BOARD_PRESENCE_UPDATE, (input) => {
      const update = BoardPresenceUpdateSchema.safeParse(input);
      if (!update.success || !socket.data.joinedSlateIds.includes(update.data.slateId)) return;
      if (socket.data.presenceStatus === update.data.status) return;

      socket.data.presenceStatus = update.data.status;
      publishBoardPresence(update.data.slateId);
    });

    socket.on(SOCKET_EVENTS.BOARD_JOIN, async (slateId, acknowledge) => {
      try {
        const parsedSlateId = BoardJoinPayloadSchema.safeParse(slateId);
        if (!parsedSlateId.success) {
          acknowledge(ackFailure("INVALID_PAYLOAD", "Invalid board ID."));
          return;
        }
        const slate = await SlateModel.findById(slateId)
          .select("ownerId collaborators isPublic")
          .lean();
        if (!slate)
          return acknowledge(ackFailure("NOT_FOUND", "Board not found.", { status: 404 }));
        const userId = socket.data.userId;
        const canView =
          (slate.isPublic ?? true) ||
          slate.ownerId === userId ||
          slate.collaborators.some((person) => person.userId === userId);
        if (!canView)
          return acknowledge(
            ackFailure("FORBIDDEN", "You cannot view this board.", { status: 403 }),
          );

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
        const boardSockets = await socket.nsp.in(boardRoom(slateId)).fetchSockets();
        for (const boardSocket of boardSockets) {
          const cursor = boardSocket.data.boardViewports[slateId];
          if (!cursor || boardSocket.id === socket.id) continue;
          socket.emit(SOCKET_EVENTS.BOARD_CURSOR, {
            slateId,
            sessionId: boardSocket.id,
            userId: boardSocket.data.userId ?? boardSocket.id,
            name: boardSocket.data.userName ?? "Guest",
            color: boardSocket.data.userColor ?? "#54776e",
            ...cursor,
          });
        }
        if (canEdit && !socket.data.editorSlateIds.includes(slateId)) {
          socket.data.editorSlateIds = [...socket.data.editorSlateIds, slateId];
        }
        await publishBoardPresence(slateId);
        acknowledge(ackSuccess(undefined));
      } catch {
        acknowledge(ackFailure("UNAVAILABLE", "Could not join this board.", { retryable: true }));
      }
    });

    socket.on(SOCKET_EVENTS.BOARD_LEAVE, (slateId) => {
      if (socket.data.joinedSlateIds.includes(slateId))
        socket.to(boardRoom(slateId)).emit(SOCKET_EVENTS.BOARD_CURSOR, {
          slateId,
          userId: socket.data.userId ?? socket.id,
          name: socket.data.userName ?? "Guest",
          color: socket.data.userColor ?? "#54776e",
          sessionId: socket.id,
          viewport: null,
          position: null,
        });
      delete socket.data.boardViewports[slateId];
      socket.leave(boardRoom(slateId));
      socket.leave(presenceRoom(slateId));
      socket.data.joinedSlateIds = socket.data.joinedSlateIds.filter((id) => id !== slateId);
      socket.data.editorSlateIds = socket.data.editorSlateIds.filter((id) => id !== slateId);
      publishBoardPresence(slateId);
    });

    // Home cards watch the roster without making their viewer count as being in each slate.
    socket.on(SOCKET_EVENTS.BOARD_WATCH, async (slateId, acknowledge) => {
      try {
        const parsedSlateId = BoardWatchPayloadSchema.safeParse(slateId);
        if (!parsedSlateId.success) {
          acknowledge(ackFailure("INVALID_PAYLOAD", "Invalid board ID."));
          return;
        }
        const slate = await SlateModel.findById(slateId)
          .select("ownerId collaborators isPublic")
          .lean();
        if (!slate)
          return acknowledge(ackFailure("NOT_FOUND", "Board not found.", { status: 404 }));
        const userId = socket.data.userId;
        const canView =
          (slate.isPublic ?? true) ||
          slate.ownerId === userId ||
          slate.collaborators.some((person) => person.userId === userId);
        if (!canView)
          return acknowledge(
            ackFailure("FORBIDDEN", "You cannot view this board.", { status: 403 }),
          );

        await socket.join(presenceRoom(slateId));
        await publishBoardPresence(slateId);
        acknowledge(ackSuccess(undefined));
      } catch {
        acknowledge(ackFailure("UNAVAILABLE", "Could not watch this board.", { retryable: true }));
      }
    });

    socket.on(SOCKET_EVENTS.BOARD_UNWATCH, (slateId) => {
      if (socket.data.joinedSlateIds.includes(slateId)) return;
      socket.leave(presenceRoom(slateId));
    });

    socket.on(SOCKET_EVENTS.BOARD_PREVIEW, (input) => {
      const preview = BoardPreviewSchema.safeParse(input);
      if (
        !preview.success ||
        !socket.data.joinedSlateIds.includes(preview.data.slateId) ||
        !socket.data.editorSlateIds.includes(preview.data.slateId)
      )
        return;
      socket.to(boardRoom(preview.data.slateId)).emit(SOCKET_EVENTS.BOARD_PREVIEW, preview.data);
    });

    socket.on(SOCKET_EVENTS.NOTE_COLLABORATION_JOIN, async (input, acknowledge) => {
      const parsed = NoteCollaborationJoinPayloadSchema.safeParse(input);
      if (!parsed.success) {
        acknowledge(ackFailure("INVALID_PAYLOAD", "Invalid shared note request."));
        return;
      }
      const { slateId, nodeId } = parsed.data;
      try {
        if (!socket.data.joinedSlateIds.includes(slateId)) {
          acknowledge(
            ackFailure("NOT_READY", "Join this board before opening a shared note.", {
              retryable: true,
            }),
          );
          return;
        }
        if (!socket.data.editorSlateIds.includes(slateId)) {
          acknowledge(
            ackFailure("FORBIDDEN", "Editor access is required to open a shared note.", {
              status: 403,
            }),
          );
          return;
        }
        const node = await CanvasNodeModel.findOne({ _id: nodeId, slateId })
          .select("collaborationState collaborationSeedOwner collaborationSeedAt")
          .lean();
        if (!node) {
          acknowledge(ackFailure("NOT_FOUND", "Note not found.", { status: 404 }));
          return;
        }
        const existingState = await loadNoteCollaborationState(slateId, nodeId);
        if (existingState) {
          acknowledge(ackSuccess({ state: existingState }));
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
            previousOwner.emit(SOCKET_EVENTS.NOTE_COLLABORATION_SEED_RELEASED, { slateId, nodeId });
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
        acknowledge(
          ackSuccess({
            state: latestState,
            shouldSeed,
            waiting: !latestState && !shouldSeed,
          }),
        );
      } catch {
        acknowledge(ackFailure("INTERNAL", "Could not open shared note.", { retryable: true }));
      }
    });

    socket.on(SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE, async (request, acknowledge) => {
      const parsed = NoteCollaborationUpdatePayloadSchema.safeParse(request);
      if (!parsed.success) {
        acknowledge(ackFailure("INVALID_PAYLOAD", "Invalid shared note update."));
        return;
      }
      if (
        !socket.data.joinedSlateIds.includes(parsed.data.slateId) ||
        !socket.data.editorSlateIds.includes(parsed.data.slateId)
      ) {
        acknowledge(
          ackFailure("FORBIDDEN", "Editor access is required to sync this note.", { status: 403 }),
        );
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
            acknowledge(
              ackFailure("NOT_READY", "This note is still being initialized.", { retryable: true }),
            );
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
        socket.to(boardRoom(parsed.data.slateId)).emit(SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE, {
          ...parsed.data,
          update: new Uint8Array(mergedState),
        });
        acknowledge(ackSuccess(undefined));
      } catch (error) {
        logger.error(
          { err: error, slateId: parsed.data.slateId, nodeId: parsed.data.nodeId },
          "Could not persist shared note update",
        );
        // The next reconnect sends the local Yjs state again; updates are idempotent.
        acknowledge(
          ackFailure("UNAVAILABLE", "Could not sync this note yet.", { retryable: true }),
        );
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
            boardIo
              ?.to(boardRoom(parsed.data.slateId))
              .emit(SOCKET_EVENTS.NOTE_COLLABORATION_SEED_RELEASED, {
                slateId: parsed.data.slateId,
                nodeId: parsed.data.nodeId,
              });
          }
        }
      }
    });

    socket.on(SOCKET_EVENTS.NOTE_COLLABORATION_LEAVE, async (input) => {
      const parsed = NoteCollaborationLeavePayloadSchema.safeParse(input);
      if (!parsed.success) return;
      const { slateId, nodeId } = parsed.data;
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
        boardIo?.to(boardRoom(slateId)).emit(SOCKET_EVENTS.NOTE_COLLABORATION_SEED_RELEASED, {
          slateId,
          nodeId,
        });
      }
    });

    socket.on(SOCKET_EVENTS.BOARD_MUTATION, async (request, acknowledge) => {
      try {
        const parsed = BoardMutationRequestSchema.safeParse(request);
        if (!parsed.success) {
          acknowledge(ackFailure("INVALID_PAYLOAD", "Invalid board mutation."));
          return;
        }
        // Only clients already in this board room may save through its live connection.
        if (!socket.data.joinedSlateIds.includes(parsed.data.slateId)) {
          acknowledge(
            ackFailure("NOT_READY", "The board connection is still joining.", {
              status: 503,
              retryable: true,
            }),
          );
          return;
        }
        const userId = socket.data.userId;
        const userName = socket.data.userName;
        if (!userId || !userName || !socket.data.editorSlateIds.includes(parsed.data.slateId)) {
          acknowledge(
            ackFailure("FORBIDDEN", "Editor permissions are required to save changes.", {
              status: 403,
            }),
          );
          return;
        }
        const mutation = parsed.data.mutation;
        const result = await applyBoardMutationOnSlate(parsed.data.slateId, mutation, {
          id: userId,
          name: userName,
        });
        acknowledge(ackSuccess(result));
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
        const code =
          status === 400
            ? "INVALID_PAYLOAD"
            : status === 403
              ? "FORBIDDEN"
              : status === 404
                ? "NOT_FOUND"
                : status === 409
                  ? "CONFLICT"
                  : "INTERNAL";
        acknowledge(
          ackFailure(
            code,
            error instanceof Error ? error.message : "Could not save this board change.",
            { status, retryable: status >= 500 },
          ),
        );
      }
    });

    socket.on(SOCKET_EVENTS.BOARD_VOTE, async (request, acknowledge) => {
      const parsed = BoardVoteRequestSchema.safeParse(request);
      if (!parsed.success) {
        acknowledge(ackFailure("INVALID_PAYLOAD", "Invalid vote request."));
        return;
      }
      const { slateId, nodeId, voted } = parsed.data;
      const userId = socket.data.userId;
      if (!userId) {
        acknowledge(ackFailure("UNAUTHENTICATED", "Sign in to vote.", { status: 401 }));
        return;
      }
      if (!socket.data.joinedSlateIds.includes(slateId)) {
        acknowledge(ackFailure("NOT_READY", "Join the board before voting.", { status: 503 }));
        return;
      }
      try {
        const slate = await SlateModel.findById(slateId)
          .select("ownerId collaborators isPublic")
          .lean();
        if (!slate) {
          acknowledge(ackFailure("NOT_FOUND", "Board not found.", { status: 404 }));
          return;
        }
        const canView =
          (slate.isPublic ?? true) ||
          slate.ownerId === userId ||
          slate.collaborators.some((person) => person.userId === userId);
        if (!canView) {
          acknowledge(ackFailure("FORBIDDEN", "You cannot vote on this board.", { status: 403 }));
          return;
        }
        const node = await CanvasNodeModel.findOneAndUpdate(
          { _id: nodeId, slateId },
          voted ? { $addToSet: { votes: userId } } : { $pull: { votes: userId } },
          { returnDocument: "after", projection: { votes: 1 } },
        ).lean();
        if (!node) {
          acknowledge(ackFailure("NOT_FOUND", "Note not found.", { status: 404 }));
          return;
        }
        const update = { slateId, nodeId, votes: node.votes };
        boardIo?.to(boardRoom(slateId)).emit(SOCKET_EVENTS.BOARD_VOTES_UPDATED, update);
        acknowledge(ackSuccess(update));
      } catch (error) {
        logger.error({ err: error, slateId, nodeId }, "Could not toggle note vote");
        acknowledge(ackFailure("INTERNAL", "Could not save your vote.", { retryable: true }));
      }
    });

    socket.on(SOCKET_EVENTS.BOARD_HISTORY_STEP, async (request, acknowledge) => {
      const parsed = BoardHistoryStepPayloadSchema.safeParse(request);
      if (!parsed.success) {
        acknowledge(ackFailure("INVALID_PAYLOAD", "Invalid board history request."));
        return;
      }
      const { slateId, direction } = parsed.data;
      try {
        if (!socket.data.joinedSlateIds.includes(slateId)) {
          acknowledge(
            ackFailure("NOT_READY", "Join this board before changing its history.", {
              retryable: true,
            }),
          );
          return;
        }
        const userId = socket.data.userId;
        const userName = socket.data.userName;
        if (!userId || !userName) {
          acknowledge(
            ackFailure("UNAUTHENTICATED", "Sign in to change board history.", { status: 401 }),
          );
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
          acknowledge(
            ackFailure("FORBIDDEN", "Editor permissions are required to change history.", {
              status: 403,
            }),
          );
          return;
        }
        const result = await stepBoardHistory(slateId, direction, { id: userId, name: userName });
        if (result) await publishBoardChanged(slateId);
        acknowledge(ackSuccess(result ?? { kind: "empty", message: `Nothing to ${direction}.` }));
      } catch (error) {
        acknowledge(
          ackFailure(
            "INTERNAL",
            error instanceof Error ? error.message : "Could not change board history.",
            { retryable: true },
          ),
        );
      }
    });

    socket.on("disconnect", async () => {
      const joinedSlateIds = [...socket.data.joinedSlateIds];
      for (const slateId of joinedSlateIds)
        socket.to(boardRoom(slateId)).emit(SOCKET_EVENTS.BOARD_CURSOR, {
          slateId,
          sessionId: socket.id,
          userId: socket.data.userId ?? socket.id,
          name: socket.data.userName ?? "Guest",
          color: socket.data.userColor ?? "#54776e",
          viewport: null,
          position: null,
        });
      socket.data.boardViewports = {};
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
          boardIo
            ?.to(boardRoom(releasedSeed.slateId))
            .emit(SOCKET_EVENTS.NOTE_COLLABORATION_SEED_RELEASED, {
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

// Save the board's activity time before notifying clients so lists sort by actual board work.
export async function publishBoardChanged(slateId: string) {
  await SlateModel.updateOne({ _id: slateId }, { $set: { updatedAt: new Date() } });
  boardIo?.to(presenceRoom(slateId)).emit(SOCKET_EVENTS.BOARD_CHANGED, { slateId });
}

export async function publishBoardMutation(slateId: string, mutation: BoardMutationResult) {
  await SlateModel.updateOne({ _id: slateId }, { $set: { updatedAt: new Date() } });
  // Send the changed note or line itself, so open boards update without a full reload.
  boardIo
    ?.to(boardRoom(slateId))
    .emit(SOCKET_EVENTS.BOARD_MUTATION_APPLIED, { slateId, ...mutation });
  // Still refresh board lists and activity, but do not make every open board fetch a snapshot.
  boardIo
    ?.to(presenceRoom(slateId))
    .emit(SOCKET_EVENTS.BOARD_CHANGED, { slateId, refreshBoard: false });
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
      if (socket.data.userId) socket.emit(SOCKET_EVENTS.BOARD_PRESENCE, presence);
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
