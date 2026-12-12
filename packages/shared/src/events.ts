import { z } from "zod";
import { MAX_NOTE_CONTENT_LENGTH } from "#/constants";
import type { Point, SlateEdge, SlateNoteNode, SlateUndoResult } from "#/schemas";
import { DimensionsSchema, PointSchema, SlateMutationSchema } from "#/schemas";

// Keep the wire names in one place and use these constants in both event maps and emit/on calls.
export const SOCKET_EVENTS: {
  readonly SLATE_JOIN: "slate:join";
  readonly SLATE_LEAVE: "slate:leave";
  readonly SLATE_WATCH: "slate:watch";
  readonly SLATE_UNWATCH: "slate:unwatch";
  readonly SLATE_HISTORY_STEP: "slate:history:step";
  readonly SLATE_MUTATION: "slate:mutation";
  readonly SLATE_MUTATION_APPLIED: "slate:mutation:applied";
  readonly SLATE_VOTE: "slate:vote";
  readonly SLATE_VOTES_UPDATED: "slate:votes:updated";
  readonly SLATE_PREVIEW: "slate:preview";
  readonly SLATE_CURSOR: "slate:cursor";
  readonly SLATE_PRESENCE_UPDATE: "slate:presence:update";
  readonly SLATE_PRESENCE: "slate:presence";
  readonly SLATE_CHANGED: "slate:changed";
  readonly NOTE_COLLABORATION_JOIN: "note:collaboration:join";
  readonly NOTE_COLLABORATION_LEAVE: "note:collaboration:leave";
  readonly NOTE_COLLABORATION_UPDATE: "note:collaboration:update";
  readonly NOTE_COLLABORATION_SEED_RELEASED: "note:collaboration:seed:released";
  readonly NOTE_COLLABORATION_RESET: "note:collaboration:reset";
} = {
  SLATE_JOIN: "slate:join",
  SLATE_LEAVE: "slate:leave",
  SLATE_WATCH: "slate:watch",
  SLATE_UNWATCH: "slate:unwatch",
  SLATE_HISTORY_STEP: "slate:history:step",
  SLATE_MUTATION: "slate:mutation",
  SLATE_MUTATION_APPLIED: "slate:mutation:applied",
  SLATE_VOTE: "slate:vote",
  SLATE_VOTES_UPDATED: "slate:votes:updated",
  SLATE_PREVIEW: "slate:preview",
  SLATE_CURSOR: "slate:cursor",
  SLATE_PRESENCE_UPDATE: "slate:presence:update",
  SLATE_PRESENCE: "slate:presence",
  SLATE_CHANGED: "slate:changed",
  NOTE_COLLABORATION_JOIN: "note:collaboration:join",
  NOTE_COLLABORATION_LEAVE: "note:collaboration:leave",
  NOTE_COLLABORATION_UPDATE: "note:collaboration:update",
  NOTE_COLLABORATION_SEED_RELEASED: "note:collaboration:seed:released",
  NOTE_COLLABORATION_RESET: "note:collaboration:reset",
};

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

export const SlateJoinPayloadSchema = SlateIdSchema;
export const SlateWatchPayloadSchema = SlateIdSchema;
export const SlateHistoryStepPayloadSchema = z.object({
  slateId: SlateIdSchema,
  direction: z.enum(["undo", "redo"]),
});
export const SlateMutationRequestSchema = z.object({
  slateId: SlateIdSchema,
  mutation: SlateMutationSchema,
});
export const SlatePreviewSchema = z
  .object({
    slateId: SlateIdSchema,
    nodeId: NodeIdSchema,
    position: PointSchema.optional(),
    dimensions: DimensionsSchema.optional(),
  })
  .refine((preview) => preview.position || preview.dimensions);
export const SlateVoteRequestSchema = z.object({
  slateId: SlateIdSchema,
  nodeId: NodeIdSchema,
  voted: z.boolean(),
});
export const SlateVotesUpdatedSchema = z.object({
  slateId: SlateIdSchema,
  nodeId: NodeIdSchema,
  votes: z.array(z.string()),
});
export const SlateCursorPayloadSchema = z.object({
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
export const SlatePresenceUpdateSchema = z.object({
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
  generation: z.number().int().nonnegative().default(0),
});

export type SlatePresenceStatus = "active" | "away";
export type SlatePreview = z.infer<typeof SlatePreviewSchema>;
export interface SlateChangedMessage {
  slateId: string;
  refreshSlate?: boolean;
}

export interface SlateMutationResult {
  mutationId: string;
  node?: SlateNoteNode;
  edge?: SlateEdge | null;
  deletedNodeId?: string;
  deletedEdgeId?: string;
}

export type SlateHistoryAcknowledgement = AckResult<
  SlateUndoResult | { kind: "empty"; message: string }
>;
export type SlateMutationAcknowledgement = AckResult<SlateMutationResult>;
export type VoidAcknowledgement = AckResult<void>;

export interface SlatePresence {
  slateId: string;
  users: Array<{ userId: string; name: string; status: SlatePresenceStatus }>;
}

export interface SlateCursorMessage {
  slateId: string;
  sessionId: string;
  userId: string;
  name: string;
  color: string;
  viewport: z.infer<typeof SlateCursorPayloadSchema>["viewport"];
  position?: Point | null;
}

export type NoteCollaborationRequest = Omit<
  z.infer<typeof NoteCollaborationUpdatePayloadSchema>,
  "update"
> & { update: Uint8Array<ArrayBufferLike> };
export type NoteCollaborationJoinResult = AckResult<{
  state?: Uint8Array | null;
  collaborationGeneration?: number;
  shouldSeed?: boolean;
  waiting?: boolean;
}>;

export interface ClientToServerEvents {
  [SOCKET_EVENTS.SLATE_VOTE]: (
    request: z.infer<typeof SlateVoteRequestSchema>,
    acknowledge: (result: AckResult<z.infer<typeof SlateVotesUpdatedSchema>>) => void,
  ) => void;
  [SOCKET_EVENTS.SLATE_JOIN]: (
    slateId: z.infer<typeof SlateJoinPayloadSchema>,
    acknowledge: (result: VoidAcknowledgement) => void,
  ) => void;
  [SOCKET_EVENTS.SLATE_LEAVE]: (slateId: string) => void;
  [SOCKET_EVENTS.SLATE_WATCH]: (
    slateId: z.infer<typeof SlateWatchPayloadSchema>,
    acknowledge: (result: VoidAcknowledgement) => void,
  ) => void;
  [SOCKET_EVENTS.SLATE_UNWATCH]: (slateId: string) => void;
  [SOCKET_EVENTS.SLATE_HISTORY_STEP]: (
    request: z.infer<typeof SlateHistoryStepPayloadSchema>,
    acknowledge: (result: SlateHistoryAcknowledgement) => void,
  ) => void;
  [SOCKET_EVENTS.SLATE_MUTATION]: (
    request: z.infer<typeof SlateMutationRequestSchema>,
    acknowledge: (result: SlateMutationAcknowledgement) => void,
  ) => void;
  [SOCKET_EVENTS.SLATE_PREVIEW]: (preview: SlatePreview) => void;
  [SOCKET_EVENTS.SLATE_CURSOR]: (cursor: z.infer<typeof SlateCursorPayloadSchema>) => void;
  [SOCKET_EVENTS.SLATE_PRESENCE_UPDATE]: (
    update: z.infer<typeof SlatePresenceUpdateSchema>,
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
  [SOCKET_EVENTS.SLATE_VOTES_UPDATED]: (message: z.infer<typeof SlateVotesUpdatedSchema>) => void;
  [SOCKET_EVENTS.SLATE_CHANGED]: (message: SlateChangedMessage) => void;
  [SOCKET_EVENTS.SLATE_MUTATION_APPLIED]: (
    message: SlateMutationResult & { slateId: string },
  ) => void;
  [SOCKET_EVENTS.SLATE_PREVIEW]: (preview: SlatePreview) => void;
  [SOCKET_EVENTS.SLATE_CURSOR]: (cursor: SlateCursorMessage) => void;
  [SOCKET_EVENTS.SLATE_PRESENCE]: (presence: SlatePresence) => void;
  [SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE]: (message: NoteCollaborationRequest) => void;
  [SOCKET_EVENTS.NOTE_COLLABORATION_SEED_RELEASED]: (message: {
    slateId: string;
    nodeId: string;
  }) => void;
  [SOCKET_EVENTS.NOTE_COLLABORATION_RESET]: (message: {
    slateId: string;
    nodeId: string;
    generation: number;
  }) => void;
}
