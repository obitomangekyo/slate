import type { Server as HttpServer } from "node:http";
import {
  ackFailure,
  ackSuccess,
  type ClientToServerEvents,
  NoteCollaborationJoinPayloadSchema,
  NoteCollaborationLeavePayloadSchema,
  NoteCollaborationUpdatePayloadSchema,
  type ServerToClientEvents,
  SlateCursorPayloadSchema,
  SlateHistoryStepPayloadSchema,
  SlateJoinPayloadSchema,
  SlateMutationRequestSchema,
  type SlateMutationResult,
  type SlatePresenceStatus,
  SlatePresenceUpdateSchema,
  SlatePreviewSchema,
  SlateVoteRequestSchema,
  SlateWatchPayloadSchema,
  SOCKET_EVENTS,
} from "@slate/shared";
import { createAdapter } from "@socket.io/redis-adapter";
import { createClient } from "redis";
import { Server } from "socket.io";
import { env } from "#/env";
import { ACCESS_COOKIE_NAME, verifyAccessToken } from "#/lib/auth";
import { NodeModel } from "#/models/node";
import { NoteModel } from "#/models/note";
import { SlateModel } from "#/models/slate";
import {
  applyNoteCollaborationUpdate,
  getNoteCollaborationGeneration,
  loadNoteCollaborationState,
} from "#/services/noteCollaboration";
import { applySlateMutationOnSlate } from "#/services/slateMutation";
import { stepSlateHistory } from "#/services/slateUndo";
import { logger } from "#/utils/logger";

interface SlateSocketData {
  userId: string | undefined;
  userName: string | undefined;
  userColor: string | undefined;
  presenceStatus: SlatePresenceStatus;
  joinedSlateIds: string[];
  editorSlateIds: string[];
  collaborationSeedNodeIds: string[];
  collaborationPendingNodeIds: string[];
  collaborationSeedReleaseRequestedNodeIds: string[];
  slateViewports: Record<
    string,
    {
      viewport: NonNullable<ReturnType<typeof SlateCursorPayloadSchema.parse>["viewport"]>;
      position?: NonNullable<ReturnType<typeof SlateCursorPayloadSchema.parse>["position"]>;
    }
  >;
}

const COLLABORATION_SEED_LEASE_MS = 15_000;

let slateIo:
  | Server<ClientToServerEvents, ServerToClientEvents, object, SlateSocketData>
  | undefined;

// Attach the slate's live channel to the same HTTP server as the REST API.
export async function attachSlateRealtime(httpServer: HttpServer) {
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

  slateIo = new Server<ClientToServerEvents, ServerToClientEvents, object, SlateSocketData>(
    httpServer,
    {
      cors: { origin: env.CORS_ORIGINS, credentials: true },
    },
  );
  slateIo.adapter(createAdapter(redisPublisher, redisSubscriber));

  // A valid login cookie identifies the collaborator; public slates still allow guest viewers.
  slateIo.use(async (socket, next) => {
    try {
      const cookieHeader = socket.request.headers.cookie ?? "";
      const accessCookie = cookieHeader
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${ACCESS_COOKIE_NAME}=`));
      const token = accessCookie?.slice(ACCESS_COOKIE_NAME.length + 1);
      const user = token ? await verifyAccessToken(decodeURIComponent(token)) : null;
      socket.data.userId = user?.id;
      socket.data.userName = user?.name;
      socket.data.userColor = user?.color;
      socket.data.presenceStatus = "active";
      socket.data.joinedSlateIds = [];
      socket.data.editorSlateIds = [];
      socket.data.collaborationSeedNodeIds = [];
      socket.data.collaborationPendingNodeIds = [];
      socket.data.collaborationSeedReleaseRequestedNodeIds = [];
      socket.data.slateViewports = {};
      next();
    } catch (error) {
      next(error instanceof Error ? error : new Error("Socket authentication failed."));
    }
  });

  slateIo.on("connection", (socket) => {
    socket.on(SOCKET_EVENTS.SLATE_CURSOR, (input) => {
      const cursor = SlateCursorPayloadSchema.safeParse(input);
      if (!cursor.success || !socket.data.joinedSlateIds.includes(cursor.data.slateId)) return;
      if (cursor.data.viewport) {
        socket.data.slateViewports[cursor.data.slateId] = {
          viewport: cursor.data.viewport,
          ...(cursor.data.position && { position: cursor.data.position }),
        };
      } else {
        delete socket.data.slateViewports[cursor.data.slateId];
      }
      socket.to(slateRoom(cursor.data.slateId)).emit(SOCKET_EVENTS.SLATE_CURSOR, {
        slateId: cursor.data.slateId,
        ...(cursor.data.viewport && { viewport: cursor.data.viewport }),
        ...(cursor.data.position && { position: cursor.data.position }),
        sessionId: socket.id,
        userId: socket.data.userId || socket.id,
        name: socket.data.userName || "Guest",
        color: socket.data.userColor || "#54776e",
      });
    });
    socket.on(SOCKET_EVENTS.SLATE_PRESENCE_UPDATE, (input) => {
      const update = SlatePresenceUpdateSchema.safeParse(input);
      if (!update.success || !socket.data.joinedSlateIds.includes(update.data.slateId)) return;
      if (socket.data.presenceStatus === update.data.status) return;

      socket.data.presenceStatus = update.data.status;
      publishSlatePresence(update.data.slateId);
    });

    socket.on(SOCKET_EVENTS.SLATE_JOIN, async (slateId, acknowledge) => {
      try {
        const parsedSlateId = SlateJoinPayloadSchema.safeParse(slateId);
        if (!parsedSlateId.success) {
          acknowledge(ackFailure("INVALID_PAYLOAD", "Invalid slate ID."));
          return;
        }
        const slate = await SlateModel.findById(slateId)
          .select("ownerId collaborators isPublic")
          .lean();
        if (!slate)
          return acknowledge(ackFailure("NOT_FOUND", "Slate not found.", { status: 404 }));
        const userId = socket.data.userId;
        const canView =
          (slate.isPublic ?? true) ||
          slate.ownerId === userId ||
          slate.collaborators.some((person) => person.userId === userId);
        if (!canView)
          return acknowledge(ackFailure("NOT_FOUND", "Slate not found.", { status: 404 }));

        const canEdit = !!(
          slate.ownerId === userId ||
          slate.collaborators.some((person) => person.userId === userId && person.role === "editor")
        );
        if (!socket.data.joinedSlateIds.includes(slateId)) {
          socket.data.joinedSlateIds = [...socket.data.joinedSlateIds, slateId];
          await socket.join(slateRoom(slateId));
          await socket.join(presenceRoom(slateId));
        }
        const slateSockets = await socket.nsp.in(slateRoom(slateId)).fetchSockets();
        for (const slateSocket of slateSockets) {
          const cursor = slateSocket.data.slateViewports[slateId];
          if (!cursor || slateSocket.id === socket.id) continue;
          socket.emit(SOCKET_EVENTS.SLATE_CURSOR, {
            slateId,
            sessionId: slateSocket.id,
            userId: slateSocket.data.userId || slateSocket.id,
            name: slateSocket.data.userName || "Guest",
            color: slateSocket.data.userColor || "#54776e",
            ...(cursor.viewport && { viewport: cursor.viewport }),
            ...(cursor.position && { position: cursor.position }),
          });
        }
        if (canEdit && !socket.data.editorSlateIds.includes(slateId)) {
          socket.data.editorSlateIds = [...socket.data.editorSlateIds, slateId];
        }
        await publishSlatePresence(slateId);
        acknowledge(ackSuccess(undefined));
      } catch {
        acknowledge(ackFailure("UNAVAILABLE", "Could not join this slate.", { retryable: true }));
      }
    });

    socket.on(SOCKET_EVENTS.SLATE_LEAVE, (slateId) => {
      if (socket.data.joinedSlateIds.includes(slateId))
        socket.to(slateRoom(slateId)).emit(SOCKET_EVENTS.SLATE_CURSOR, {
          slateId,
          userId: socket.data.userId || socket.id,
          name: socket.data.userName || "Guest",
          color: socket.data.userColor || "#54776e",
          sessionId: socket.id,
        });
      delete socket.data.slateViewports[slateId];
      socket.leave(slateRoom(slateId));
      socket.leave(presenceRoom(slateId));
      socket.data.joinedSlateIds = socket.data.joinedSlateIds.filter((id) => id !== slateId);
      socket.data.editorSlateIds = socket.data.editorSlateIds.filter((id) => id !== slateId);
      publishSlatePresence(slateId);
    });

    // Home cards watch the roster without making their viewer count as being in each slate.
    socket.on(SOCKET_EVENTS.SLATE_WATCH, async (slateId, acknowledge) => {
      try {
        const parsedSlateId = SlateWatchPayloadSchema.safeParse(slateId);
        if (!parsedSlateId.success) {
          acknowledge(ackFailure("INVALID_PAYLOAD", "Invalid slate ID."));
          return;
        }
        const slate = await SlateModel.findById(slateId)
          .select("ownerId collaborators isPublic")
          .lean();
        if (!slate)
          return acknowledge(ackFailure("NOT_FOUND", "Slate not found.", { status: 404 }));
        const userId = socket.data.userId;
        const canView =
          (slate.isPublic ?? true) ||
          slate.ownerId === userId ||
          slate.collaborators.some((person) => person.userId === userId);
        if (!canView)
          return acknowledge(ackFailure("NOT_FOUND", "Slate not found.", { status: 404 }));

        await socket.join(presenceRoom(slateId));
        await publishSlatePresence(slateId);
        acknowledge(ackSuccess(undefined));
      } catch {
        acknowledge(ackFailure("UNAVAILABLE", "Could not watch this slate.", { retryable: true }));
      }
    });

    socket.on(SOCKET_EVENTS.SLATE_UNWATCH, (slateId) => {
      if (socket.data.joinedSlateIds.includes(slateId)) return;
      socket.leave(presenceRoom(slateId));
    });

    socket.on(SOCKET_EVENTS.SLATE_PREVIEW, (input) => {
      const preview = SlatePreviewSchema.safeParse(input);
      if (
        !preview.success ||
        !socket.data.joinedSlateIds.includes(preview.data.slateId) ||
        !socket.data.editorSlateIds.includes(preview.data.slateId)
      )
        return;
      socket.to(slateRoom(preview.data.slateId)).emit(SOCKET_EVENTS.SLATE_PREVIEW, preview.data);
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
            ackFailure("NOT_READY", "Join this slate before opening a shared note.", {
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
        const slateNode = await NodeModel.findOne({ _id: nodeId, slateId, type: "note" }).lean();
        const node = slateNode
          ? await NoteModel.findOne({ nodeId })
              .select("collaborationState collaborationSeedOwner collaborationSeedAt")
              .lean()
          : null;
        if (!slateNode || !node) {
          acknowledge(ackFailure("NOT_FOUND", "Note not found.", { status: 404 }));
          return;
        }
        const existingState = await loadNoteCollaborationState(slateId, nodeId);
        const collaborationGeneration = await getNoteCollaborationGeneration(slateId, nodeId);
        if (existingState) {
          acknowledge(ackSuccess({ state: existingState, collaborationGeneration }));
          return;
        }
        // Only one editor seeds the saved HTML into Yjs; others wait for that
        // initial update instead of inserting duplicate copies into the CRDT.
        const staleBefore = new Date(Date.now() - COLLABORATION_SEED_LEASE_MS);
        const claim = await NoteModel.findOneAndUpdate(
          {
            nodeId,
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
          const previousOwner = slateIo?.sockets.sockets.get(node.collaborationSeedOwner);
          if (previousOwner) {
            const seedKey = `${slateId}:${nodeId}`;
            previousOwner.data.collaborationSeedNodeIds =
              previousOwner.data.collaborationSeedNodeIds.filter((id) => id !== seedKey);
            previousOwner.emit(SOCKET_EVENTS.NOTE_COLLABORATION_SEED_RELEASED, { slateId, nodeId });
          }
        }
        const latestState = await loadNoteCollaborationState(slateId, nodeId);
        const shouldSeed = !!(claim && socket.data.editorSlateIds.includes(slateId));
        if (shouldSeed) {
          socket.data.collaborationSeedNodeIds = [
            ...socket.data.collaborationSeedNodeIds,
            `${slateId}:${nodeId}`,
          ];
        }
        acknowledge(
          ackSuccess({
            ...(latestState && { state: latestState }),
            collaborationGeneration,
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
          const claim = await NoteModel.findOneAndUpdate(
            {
              nodeId: parsed.data.nodeId,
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
              const node = await NoteModel.findOne({ nodeId: parsed.data.nodeId })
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
          actorName: socket.data.userName ?? "Collaborator",
        });
        socket.data.collaborationSeedNodeIds = socket.data.collaborationSeedNodeIds.filter(
          (id) => id !== seedKey,
        );
        await NoteModel.updateOne(
          { nodeId: parsed.data.nodeId },
          { $set: { collaborationSeedOwner: null, collaborationSeedAt: null } },
        );
        // Broadcast only after MongoDB accepts the CRDT update, so collaborators
        // never observe a change that the server has not durably merged.
        socket.to(slateRoom(parsed.data.slateId)).emit(SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE, {
          ...parsed.data,
          update: new Uint8Array(mergedState),
        });
        acknowledge(ackSuccess(undefined));
      } catch (error) {
        if (error instanceof Error && error.message.includes("restored while you were editing")) {
          acknowledge(ackFailure("CONFLICT", error.message));
          return;
        }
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
          const result = await NoteModel.updateOne(
            {
              nodeId: parsed.data.nodeId,
              collaborationState: null,
              collaborationSeedOwner: socket.id,
            },
            { $set: { collaborationSeedOwner: null, collaborationSeedAt: null } },
          );
          if (result.modifiedCount) {
            slateIo
              ?.to(slateRoom(parsed.data.slateId))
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
      const result = await NoteModel.updateOne(
        {
          nodeId,
          collaborationState: null,
          collaborationSeedOwner: socket.id,
        },
        { $set: { collaborationSeedOwner: null, collaborationSeedAt: null } },
      );
      if (result.modifiedCount) {
        slateIo?.to(slateRoom(slateId)).emit(SOCKET_EVENTS.NOTE_COLLABORATION_SEED_RELEASED, {
          slateId,
          nodeId,
        });
      }
    });

    socket.on(SOCKET_EVENTS.SLATE_MUTATION, async (request, acknowledge) => {
      try {
        const parsed = SlateMutationRequestSchema.safeParse(request);
        if (!parsed.success) {
          acknowledge(ackFailure("INVALID_PAYLOAD", "Invalid slate mutation."));
          return;
        }
        // Only clients already in this slate room may save through its live connection.
        if (!socket.data.joinedSlateIds.includes(parsed.data.slateId)) {
          acknowledge(
            ackFailure("NOT_READY", "The slate connection is still joining.", {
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
        const result = await applySlateMutationOnSlate(parsed.data.slateId, mutation, {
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
            error instanceof Error ? error.message : "Could not save this slate change.",
            { status, retryable: status >= 500 },
          ),
        );
      }
    });

    socket.on(SOCKET_EVENTS.SLATE_VOTE, async (request, acknowledge) => {
      const parsed = SlateVoteRequestSchema.safeParse(request);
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
        acknowledge(ackFailure("NOT_READY", "Join the slate before voting.", { status: 503 }));
        return;
      }
      try {
        const slate = await SlateModel.findById(slateId)
          .select("ownerId collaborators isPublic")
          .lean();
        if (!slate) {
          acknowledge(ackFailure("NOT_FOUND", "Slate not found.", { status: 404 }));
          return;
        }
        const canView =
          (slate.isPublic ?? true) ||
          slate.ownerId === userId ||
          slate.collaborators.some((person) => person.userId === userId);
        if (!canView) {
          acknowledge(ackFailure("NOT_FOUND", "Slate not found.", { status: 404 }));
          return;
        }
        if (!(await NodeModel.exists({ _id: nodeId, slateId, type: "note" }))) {
          acknowledge(ackFailure("NOT_FOUND", "Note not found.", { status: 404 }));
          return;
        }
        const node = await NoteModel.findOneAndUpdate(
          { nodeId },
          voted ? { $addToSet: { votes: userId } } : { $pull: { votes: userId } },
          { returnDocument: "after", projection: { votes: 1 } },
        ).lean();
        if (!node) {
          acknowledge(ackFailure("NOT_FOUND", "Note not found.", { status: 404 }));
          return;
        }
        const update = { slateId, nodeId, votes: node.votes };
        slateIo?.to(slateRoom(slateId)).emit(SOCKET_EVENTS.SLATE_VOTES_UPDATED, update);
        acknowledge(ackSuccess(update));
      } catch (error) {
        logger.error({ err: error, slateId, nodeId }, "Could not toggle note vote");
        acknowledge(ackFailure("INTERNAL", "Could not save your vote.", { retryable: true }));
      }
    });

    socket.on(SOCKET_EVENTS.SLATE_HISTORY_STEP, async (request, acknowledge) => {
      const parsed = SlateHistoryStepPayloadSchema.safeParse(request);
      if (!parsed.success) {
        acknowledge(ackFailure("INVALID_PAYLOAD", "Invalid slate history request."));
        return;
      }
      const { slateId, direction } = parsed.data;
      try {
        if (!socket.data.joinedSlateIds.includes(slateId)) {
          acknowledge(
            ackFailure("NOT_READY", "Join this slate before changing its history.", {
              retryable: true,
            }),
          );
          return;
        }
        const userId = socket.data.userId;
        const userName = socket.data.userName;
        if (!userId || !userName) {
          acknowledge(
            ackFailure("UNAUTHENTICATED", "Sign in to change slate history.", { status: 401 }),
          );
          return;
        }
        const slate = await SlateModel.findById(slateId)
          .select("ownerId collaborators isPublic")
          .lean();
        const canView = !!(
          slate &&
          ((slate.isPublic ?? true) ||
            slate.ownerId === userId ||
            slate.collaborators.some((person) => person.userId === userId))
        );
        if (!canView) {
          acknowledge(ackFailure("NOT_FOUND", "Slate not found.", { status: 404 }));
          return;
        }
        const canEdit = !!(
          slate &&
          (slate.ownerId === userId ||
            slate.collaborators.some(
              (person) => person.userId === userId && person.role === "editor",
            ))
        );
        if (!canEdit) {
          acknowledge(
            ackFailure("FORBIDDEN", "Editor permissions are required to change history.", {
              status: 403,
            }),
          );
          return;
        }
        const result = await stepSlateHistory(slateId, direction, { id: userId, name: userName });
        if (result) await publishSlateChanged(slateId);
        acknowledge(ackSuccess(result ?? { kind: "empty", message: `Nothing to ${direction}.` }));
      } catch (error) {
        acknowledge(
          ackFailure(
            "INTERNAL",
            error instanceof Error ? error.message : "Could not change slate history.",
            { retryable: true },
          ),
        );
      }
    });

    socket.on("disconnect", async () => {
      const joinedSlateIds = [...socket.data.joinedSlateIds];
      for (const slateId of joinedSlateIds)
        socket.to(slateRoom(slateId)).emit(SOCKET_EVENTS.SLATE_CURSOR, {
          slateId,
          sessionId: socket.id,
          userId: socket.data.userId ?? socket.id,
          name: socket.data.userName ?? "Guest",
          color: socket.data.userColor ?? "#54776e",
        });
      socket.data.slateViewports = {};
      socket.data.joinedSlateIds = [];
      socket.data.editorSlateIds = [];
      const releasedSeeds = await Promise.all(
        socket.data.collaborationSeedNodeIds.map(async (key) => {
          const [slateId, nodeId] = key.split(":");
          if (!slateId || !nodeId) return null;
          const result = await NoteModel.updateOne(
            {
              nodeId,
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
          slateIo
            ?.to(slateRoom(releasedSeed.slateId))
            .emit(SOCKET_EVENTS.NOTE_COLLABORATION_SEED_RELEASED, {
              slateId: releasedSeed.slateId,
              nodeId: releasedSeed.nodeId,
            });
        }
      }
      socket.data.collaborationSeedNodeIds = [];
      for (const slateId of joinedSlateIds) publishSlatePresence(slateId);
    });
  });

  const io = slateIo;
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

// Save the slate's activity time before notifying clients so lists sort by actual slate work.
export async function publishSlateChanged(slateId: string) {
  await SlateModel.updateOne({ _id: slateId }, { $set: { updatedAt: new Date() } });
  slateIo?.to(presenceRoom(slateId)).emit(SOCKET_EVENTS.SLATE_CHANGED, { slateId });
}

export function publishNoteHistoryReset(slateId: string, nodeId: string, generation: number) {
  slateIo
    ?.to(slateRoom(slateId))
    .emit(SOCKET_EVENTS.NOTE_COLLABORATION_RESET, { slateId, nodeId, generation });
}

export async function publishSlateMutation(slateId: string, mutation: SlateMutationResult) {
  await SlateModel.updateOne({ _id: slateId }, { $set: { updatedAt: new Date() } });
  // Send the changed note or line itself, so open slates update without a full reload.
  slateIo
    ?.to(slateRoom(slateId))
    .emit(SOCKET_EVENTS.SLATE_MUTATION_APPLIED, { slateId, ...mutation });
  // Still refresh slate lists and activity, but do not make every open slate fetch a snapshot.
  slateIo
    ?.to(presenceRoom(slateId))
    .emit(SOCKET_EVENTS.SLATE_CHANGED, { slateId, refreshSlate: false });
}

export async function syncCollaboratorEditorAccess(
  slateId: string,
  userId: string,
  role: "editor" | "viewer",
) {
  if (!slateIo) return;
  const sockets = await slateIo.in(slateRoom(slateId)).fetchSockets();
  for (const socket of sockets) {
    if (socket.data.userId !== userId) continue;
    const editorSlateIds = socket.data.editorSlateIds.filter((id) => id !== slateId);
    if (role === "editor") editorSlateIds.push(slateId);
    socket.data.editorSlateIds = editorSlateIds;
  }
}

async function publishSlatePresence(slateId: string) {
  if (!slateIo) return;
  try {
    const sockets = await slateIo.in(slateRoom(slateId)).fetchSockets();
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
    // Public slate visitors only receive names when they are signed in.
    const watchers = await slateIo.in(presenceRoom(slateId)).fetchSockets();
    for (const socket of watchers) {
      if (socket.data.userId) socket.emit(SOCKET_EVENTS.SLATE_PRESENCE, presence);
    }
  } catch (error) {
    // Redis can disconnect while sockets are closing; presence is best effort
    // and must not crash the API during graceful shutdown or reconnect.
    logger.warn({ err: error, slateId }, "Could not publish slate presence");
  }
}

function slateRoom(slateId: string) {
  return `slate:${slateId}`;
}

function presenceRoom(slateId: string) {
  return `slate-presence:${slateId}`;
}
