import { type InferSchemaType, model, Schema } from "mongoose";
import { baseSchemaOptions } from "#/models/__base";

// Keep each accepted board change so collaborators can see what happened later.
const boardActivitySchema = new Schema(
  {
    slateId: { type: Schema.Types.ObjectId, ref: "Slate", required: true, index: true },
    actorId: { type: String, required: true, index: true },
    actorName: { type: String, required: true },
    action: {
      type: String,
      enum: [
        "note.created",
        "note.edited",
        "note.moved",
        "note.tone_changed",
        "note.resized",
        "note.deleted",
        "note.restored",
        "edge.created",
        "edge.updated",
        "edge.deleted",
      ],
      required: true,
    },
    nodeId: { type: String, required: true },
    summary: { type: String, required: true },
    // The pair lets undo restore only what changed and refuse stale reversals.
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },
    nodeVersion: { type: Number, default: null },
    undoneAt: { type: Date, default: null },
    undoneBy: { type: String, default: null },
    historyAction: { type: String, enum: ["undo", "redo"], default: null },
    targetActivityId: { type: String, default: null },
    redoAvailable: { type: Boolean, default: false },
    mutationId: { type: String, default: null },
    mutationResult: { type: Schema.Types.Mixed, default: null },
  },
  baseSchemaOptions,
);

boardActivitySchema.index({ slateId: 1, createdAt: -1, _id: -1 });
boardActivitySchema.index(
  { slateId: 1, mutationId: 1 },
  { unique: true, partialFilterExpression: { mutationId: { $type: "string" } } },
);

export type BoardActivityDocument = InferSchemaType<typeof boardActivitySchema>;
export const BoardActivityModel = model<BoardActivityDocument>(
  "BoardActivity",
  boardActivitySchema,
);
