import {
  DEFAULT_NOTE_COLOR,
  DEFAULT_NOTE_DIMENSIONS,
  MAX_NOTE_CONTENT_LENGTH,
} from "@slate/shared";
import { type InferSchemaType, model, Schema } from "mongoose";
import { baseSchemaOptions } from "#/models/__base";

// Note revisions are immutable checkpoints. Restoring one appends a new row that
// points back to the selected revision; it never rewrites the timeline.
const noteRevisionSchema = new Schema(
  {
    slateId: { type: Schema.Types.ObjectId, ref: "Slate", required: true, index: true },
    nodeId: { type: String, required: true, index: true },
    actorId: { type: String, required: true },
    actorName: { type: String, required: true },
    content: { type: String, default: "", maxlength: MAX_NOTE_CONTENT_LENGTH },
    color: {
      type: String,
      match: /^#[0-9a-fA-F]{6}$/,
      default: DEFAULT_NOTE_COLOR,
      required: true,
    },
    dimensions: {
      width: { type: Number, required: true, default: DEFAULT_NOTE_DIMENSIONS.width },
      height: { type: Number, required: true, default: DEFAULT_NOTE_DIMENSIONS.height },
    },
    sourceRevisionId: { type: String, default: null },
    generation: { type: Number, required: true, default: 0 },
  },
  baseSchemaOptions,
);

noteRevisionSchema.index({ slateId: 1, nodeId: 1, createdAt: -1, _id: -1 });

export type NoteRevisionDocument = InferSchemaType<typeof noteRevisionSchema>;
export const NoteRevisionModel = model<NoteRevisionDocument>("NoteRevision", noteRevisionSchema);
