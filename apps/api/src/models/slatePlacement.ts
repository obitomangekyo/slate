import { type InferSchemaType, model, Schema } from "mongoose";
import { baseSchemaOptions } from "#/models/__base";

const slatePlacementSchema = new Schema(
  {
    slateId: { type: Schema.Types.ObjectId, ref: "Slate", required: true, index: true },
    // Placement references a generic slate node; notes are the current authored node type.
    nodeId: { type: Schema.Types.ObjectId, required: true, index: true },
    position: {
      x: { type: Number, required: true, default: 0 },
      y: { type: Number, required: true, default: 0 },
    },
    version: { type: Number, default: 0, required: true },
  },
  baseSchemaOptions,
);

slatePlacementSchema.index({ slateId: 1, nodeId: 1 }, { unique: true });
export type SlatePlacementDocument = InferSchemaType<typeof slatePlacementSchema>;
export const SlatePlacementModel = model<SlatePlacementDocument>(
  "SlatePlacement",
  slatePlacementSchema,
);
