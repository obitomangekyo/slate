import {
  DEFAULT_NOTE_COLOR,
  DEFAULT_NOTE_DIMENSIONS,
  MAX_NOTE_CONTENT_LENGTH,
} from "@slate/shared";
import { type InferSchemaType, model, Schema } from "mongoose";
import { baseSchemaOptions } from "#/models/__base";

const noteSchema = new Schema(
  {
    // A note is the typed content attached to one generic node.
    nodeId: {
      type: Schema.Types.ObjectId,
      ref: "Node",
      required: true,
      unique: true,
      index: true,
    },
    content: { type: String, default: "", maxlength: MAX_NOTE_CONTENT_LENGTH },
    color: {
      type: String,
      match: /^#[0-9a-fA-F]{6}$/,
      default: DEFAULT_NOTE_COLOR,
      required: true,
    },
    dimensions: {
      width: {
        type: Number,
        required: true,
        min: DEFAULT_NOTE_DIMENSIONS.width,
        default: DEFAULT_NOTE_DIMENSIONS.width,
      },
      height: {
        type: Number,
        required: true,
        min: DEFAULT_NOTE_DIMENSIONS.height,
        default: DEFAULT_NOTE_DIMENSIONS.height,
      },
    },
    votes: { type: [String], default: [] },
    collaborationState: { type: Buffer, default: null },
    collaborationVersion: { type: Number, default: 0, required: true },
    collaborationGeneration: { type: Number, default: 0, required: true },
    collaborationSeedOwner: { type: String, default: null },
    collaborationSeedAt: { type: Date, default: null },
    version: { type: Number, default: 0, required: true },
    historyUndoIds: { type: [String], default: [] },
    historyRedoIds: { type: [String], default: [] },
    currentRevisionId: { type: String, default: null },
    updatedBy: { type: String, required: true },
  },
  baseSchemaOptions,
);

noteSchema.index({ updatedAt: -1 });
export type NoteDocument = InferSchemaType<typeof noteSchema>;
export const NoteModel = model<NoteDocument>("Note", noteSchema);
