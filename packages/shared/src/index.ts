// Export shared auth contracts so both apps validate and type the same payloads.
export type {
  AuthUser,
  EmailVerificationChallenge,
  LoginInput,
  RegisterInput,
  ResendEmailVerificationResponse,
} from "#/auth";
export {
  EmailInputSchema,
  EmailVerificationChallengeSchema,
  LoginInputSchema,
  RegisterInputSchema,
  ResendEmailVerificationResponseSchema,
  UserSchema,
} from "#/auth";
// Export common canvas values and limits from one stable package entry point.
export type { CollaboratorRole } from "#/constants";
export {
  COLLABORATOR_ROLES,
  CURSOR_COLORS,
  DEFAULT_NOTE_DIMENSIONS,
  MAX_EDGE_LABEL_LENGTH,
  MAX_NOTE_CONTENT_LENGTH,
  MAX_NOTE_TEXT_LENGTH,
  MAX_PASSWORD_LENGTH,
  MAX_SLATE_TITLE_LENGTH,
  MAX_USER_NAME_LENGTH,
  MIN_NOTE_DIMENSIONS,
  MIN_PASSWORD_LENGTH,
  MIN_SLATE_TITLE_LENGTH,
  NODE_TONES,
} from "#/constants";
// Keep response envelope contracts available to both web and API code.
export type {
  ApiErrorResponse,
  ApiSuccessResponse,
} from "#/error";
export { ApiErrorSchema } from "#/error";
// Share Socket.IO event contracts so client and server use one wire protocol.
export type {
  AckErrorCode,
  AckResult,
  BoardChangedMessage,
  BoardCursorMessage,
  BoardHistoryAcknowledgement,
  BoardMutationAcknowledgement,
  BoardMutationResult,
  BoardPresence,
  BoardPreview,
  ClientToServerEvents,
  NoteCollaborationJoinResult,
  NoteCollaborationRequest,
  ServerToClientEvents,
  SlatePresenceStatus,
  VoidAcknowledgement,
} from "#/events";
export {
  AckErrorCodeSchema,
  AckFailureSchema,
  ackFailure,
  ackResultSchema,
  ackSuccess,
  BoardCursorPayloadSchema,
  BoardHistoryStepPayloadSchema,
  BoardJoinPayloadSchema,
  BoardMutationRequestSchema,
  BoardPresenceUpdateSchema,
  BoardPreviewSchema,
  BoardVoteRequestSchema,
  BoardVotesUpdatedSchema,
  BoardWatchPayloadSchema,
  NoteCollaborationJoinPayloadSchema,
  NoteCollaborationLeavePayloadSchema,
  NoteCollaborationUpdatePayloadSchema,
  SOCKET_EVENTS,
} from "#/events";
// Export the canvas data shapes used when reading and writing board contents.
export type {
  BoardActivity,
  BoardMutation,
  BoardUndoResult,
  CanvasEdge,
  CanvasNode,
  CreateSlateInput,
  Dimensions,
  InviteSlateCollaborator,
  InviteSlateCollaboratorResult,
  InviteSlateCollaboratorsInput,
  NodeTone,
  Point,
  SlateDetail,
  SlateMeta,
  SlateSummary,
  UpdateSlateCollaboratorRole,
  UpdateSlateInput,
} from "#/schemas";
export {
  BoardActivitySchema,
  BoardMutationSchema,
  BoardUndoResultSchema,
  CanvasEdgeSchema,
  CanvasNodeSchema,
  CreateSlateInputSchema,
  DimensionsSchema,
  InviteSlateCollaboratorResultSchema,
  InviteSlateCollaboratorSchema,
  InviteSlateCollaboratorsInputSchema,
  NodeToneSchema,
  NoteDimensionsInputSchema,
  PointSchema,
  SlateDetailSchema,
  SlateMetaSchema,
  SlateSummarySchema,
  UpdateSlateCollaboratorRoleSchema,
  UpdateSlateInputSchema,
} from "#/schemas";
