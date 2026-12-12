import { type InferSchemaType, model, Schema } from "mongoose";
import { baseSchemaOptions } from "#/models/__base";

const slateHistorySchema = new Schema(
  {
    slateId: { type: Schema.Types.ObjectId, ref: "Slate", required: true, index: true },
    actorId: { type: String, required: true },
    actorName: { type: String, required: true },
    action: {
      type: String,
      enum: [
        "note.created",
        "note.edited",
        "note.moved",
        "note.color_changed",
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
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },
    nodeVersion: { type: Number, default: null },
    undoneAt: { type: Date, default: null },
    undoneBy: { type: String, default: null },
    historyAction: { type: String, enum: ["undo", "redo"], default: null },
    targetActivityId: { type: String, default: null },
    redoAvailable: { type: Boolean, default: false },
  },
  baseSchemaOptions,
);

slateHistorySchema.index({ slateId: 1, createdAt: -1, _id: -1 });
export type SlateHistoryDocument = InferSchemaType<typeof slateHistorySchema>;
export const SlateHistoryModel = model<SlateHistoryDocument>("SlateHistory", slateHistorySchema);
