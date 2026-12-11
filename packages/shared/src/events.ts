import { z } from "zod";
import { MAX_NOTE_CONTENT_LENGTH } from "#/constants";
import type { BoardUndoResult, CanvasEdge, CanvasNode, Point } from "#/schemas";
import { BoardMutationSchema, DimensionsSchema, PointSchema } from "#/schemas";

// Keep the wire names in one place and use these constants in both event maps and emit/on calls.
export const SOCKET_EVENTS = {
  BOARD_JOIN: "board:join",
  BOARD_LEAVE: "board:leave",
  BOARD_WATCH: "board:watch",
  BOARD_UNWATCH: "board:unwatch",
  BOARD_HISTORY_STEP: "board:history:step",
  BOARD_MUTATION: "board:mutation",
  BOARD_MUTATION_APPLIED: "board:mutation:applied",
  BOARD_VOTE: "board:vote",
  BOARD_VOTES_UPDATED: "board:votes:updated",
  BOARD_PREVIEW: "board:preview",
  BOARD_CURSOR: "board:cursor",
  BOARD_PRESENCE_UPDATE: "board:presence:update",
  BOARD_PRESENCE: "board:presence",
  BOARD_CHANGED: "board:changed",
  NOTE_COLLABORATION_JOIN: "note:collaboration:join",
  NOTE_COLLABORATION_LEAVE: "note:collaboration:leave",
  NOTE_COLLABORATION_UPDATE: "note:collaboration:update",
  NOTE_COLLABORATION_SEED_RELEASED: "note:collaboration:seed:released",
} as const;

export const AckErrorCodeSchema = z.enum([
  "INVALID_PAYLOAD",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "NOT_READY",
  "RATE_LIMITED",
  "UNAVAILABLE",
  "INTERNAL",
]);
export type AckErrorCode = z.infer<typeof AckErrorCodeSchema>;
export const AckFailureSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    code: AckErrorCodeSchema,
    message: z.string(),
    retryable: z.boolean().optional(),
    status: z.number().int().optional(),
  }),
});
export const ackResultSchema = <T extends z.ZodType>(dataSchema: T) =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), data: dataSchema }),
    AckFailureSchema,
  ]);

// A stable acknowledgement envelope gives clients a consistent way to report and retry errors.
export type AckResult<T = undefined> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: { code: AckErrorCode; message: string; retryable?: boolean; status?: number };
    };

export function ackSuccess<T>(data: T): AckResult<T> {
  return { ok: true, data };
}

export function ackFailure(
  code: AckErrorCode,
  message: string,
  options: { retryable?: boolean; status?: number } = {},
): AckResult<never> {
  return { ok: false, error: { code, message, ...options } };
}

const SlateIdSchema = z.string().regex(/^[a-f\d]{24}$/i);
const NodeIdSchema = z.string().regex(/^[a-f\d]{24}$/i);

export const BoardJoinPayloadSchema = SlateIdSchema;
export const BoardWatchPayloadSchema = SlateIdSchema;
export const BoardHistoryStepPayloadSchema = z.object({
  slateId: SlateIdSchema,
  direction: z.enum(["undo", "redo"]),
});
export const BoardMutationRequestSchema = z.object({
  slateId: SlateIdSchema,
  mutation: BoardMutationSchema,
});
export const BoardPreviewSchema = z
  .object({
    slateId: SlateIdSchema,
    nodeId: NodeIdSchema,
    position: PointSchema.optional(),
    dimensions: DimensionsSchema.optional(),
  })
  .refine((preview) => preview.position || preview.dimensions);
export const BoardVoteRequestSchema = z.object({
  slateId: SlateIdSchema,
  nodeId: NodeIdSchema,
  voted: z.boolean(),
});
export const BoardVotesUpdatedSchema = z.object({
  slateId: SlateIdSchema,
  nodeId: NodeIdSchema,
  votes: z.array(z.string()),
});
export const BoardCursorPayloadSchema = z.object({
  slateId: SlateIdSchema,
  viewport: z
    .object({
      minX: z.number(),
      minY: z.number(),
      maxX: z.number(),
      maxY: z.number(),
    })
    .refine((rect) => rect.maxX > rect.minX && rect.maxY > rect.minY)
    .nullable(),
  position: PointSchema.nullable().optional(),
});
export const BoardPresenceUpdateSchema = z.object({
  slateId: SlateIdSchema,
  status: z.enum(["active", "away"]),
});
export const NoteCollaborationJoinPayloadSchema = z.object({
  slateId: SlateIdSchema,
  nodeId: NodeIdSchema,
});
export const NoteCollaborationLeavePayloadSchema = NoteCollaborationJoinPayloadSchema;
export const NoteCollaborationUpdatePayloadSchema = z.object({
  slateId: SlateIdSchema,
  nodeId: NodeIdSchema,
  update: z.instanceof(Uint8Array),
  content: z.string().max(MAX_NOTE_CONTENT_LENGTH),
});

export type SlatePresenceStatus = "active" | "away";
export type BoardPreview = z.infer<typeof BoardPreviewSchema>;
export interface BoardChangedMessage {
  slateId: string;
  refreshBoard?: boolean;
}

export interface BoardMutationResult {
  mutationId: string;
  node?: CanvasNode;
  version?: number;
  updatedAt?: string;
  edge?: CanvasEdge | null;
  deletedNodeId?: string;
  deletedEdgeId?: string;
}

export type BoardHistoryAcknowledgement = AckResult<
  BoardUndoResult | { kind: "empty"; message: string }
>;
export type BoardMutationAcknowledgement = AckResult<BoardMutationResult>;
export type VoidAcknowledgement = AckResult<void>;

export interface BoardPresence {
  slateId: string;
  users: Array<{ userId: string; name: string; status: SlatePresenceStatus }>;
}

export interface BoardCursorMessage {
  slateId: string;
  sessionId: string;
  userId: string;
  name: string;
  color: string;
  viewport: z.infer<typeof BoardCursorPayloadSchema>["viewport"];
  position?: Point | null;
}

export type NoteCollaborationRequest = Omit<
  z.infer<typeof NoteCollaborationUpdatePayloadSchema>,
  "update"
> & { update: Uint8Array<ArrayBufferLike> };
export type NoteCollaborationJoinResult = AckResult<{
  state?: Uint8Array | null;
  shouldSeed?: boolean;
  waiting?: boolean;
}>;

export interface ClientToServerEvents {
  [SOCKET_EVENTS.BOARD_VOTE]: (
    request: z.infer<typeof BoardVoteRequestSchema>,
    acknowledge: (result: AckResult<z.infer<typeof BoardVotesUpdatedSchema>>) => void,
  ) => void;
  [SOCKET_EVENTS.BOARD_JOIN]: (
    slateId: z.infer<typeof BoardJoinPayloadSchema>,
    acknowledge: (result: VoidAcknowledgement) => void,
  ) => void;
  [SOCKET_EVENTS.BOARD_LEAVE]: (slateId: string) => void;
  [SOCKET_EVENTS.BOARD_WATCH]: (
    slateId: z.infer<typeof BoardWatchPayloadSchema>,
    acknowledge: (result: VoidAcknowledgement) => void,
  ) => void;
  [SOCKET_EVENTS.BOARD_UNWATCH]: (slateId: string) => void;
  [SOCKET_EVENTS.BOARD_HISTORY_STEP]: (
    request: z.infer<typeof BoardHistoryStepPayloadSchema>,
    acknowledge: (result: BoardHistoryAcknowledgement) => void,
  ) => void;
  [SOCKET_EVENTS.BOARD_MUTATION]: (
    request: z.infer<typeof BoardMutationRequestSchema>,
    acknowledge: (result: BoardMutationAcknowledgement) => void,
  ) => void;
  [SOCKET_EVENTS.BOARD_PREVIEW]: (preview: BoardPreview) => void;
  [SOCKET_EVENTS.BOARD_CURSOR]: (cursor: z.infer<typeof BoardCursorPayloadSchema>) => void;
  [SOCKET_EVENTS.BOARD_PRESENCE_UPDATE]: (
    update: z.infer<typeof BoardPresenceUpdateSchema>,
  ) => void;
  [SOCKET_EVENTS.NOTE_COLLABORATION_JOIN]: (
    request: z.infer<typeof NoteCollaborationJoinPayloadSchema>,
    acknowledge: (result: NoteCollaborationJoinResult) => void,
  ) => void;
  [SOCKET_EVENTS.NOTE_COLLABORATION_LEAVE]: (
    request: z.infer<typeof NoteCollaborationLeavePayloadSchema>,
  ) => void;
  [SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE]: (
    request: NoteCollaborationRequest,
    acknowledge: (result: VoidAcknowledgement) => void,
  ) => void;
}

export interface ServerToClientEvents {
  [SOCKET_EVENTS.BOARD_VOTES_UPDATED]: (message: z.infer<typeof BoardVotesUpdatedSchema>) => void;
  [SOCKET_EVENTS.BOARD_CHANGED]: (message: BoardChangedMessage) => void;
  [SOCKET_EVENTS.BOARD_MUTATION_APPLIED]: (
    message: BoardMutationResult & { slateId: string },
  ) => void;
  [SOCKET_EVENTS.BOARD_PREVIEW]: (preview: BoardPreview) => void;
  [SOCKET_EVENTS.BOARD_CURSOR]: (cursor: BoardCursorMessage) => void;
  [SOCKET_EVENTS.BOARD_PRESENCE]: (presence: BoardPresence) => void;
  [SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE]: (message: NoteCollaborationRequest) => void;
  [SOCKET_EVENTS.NOTE_COLLABORATION_SEED_RELEASED]: (message: {
    slateId: string;
    nodeId: string;
  }) => void;
}
