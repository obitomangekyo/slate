import { type InferSchemaType, model, Schema } from "mongoose";
import { baseSchemaOptions } from "#/models/__base";

// A node is the slate identity; type-specific collections hold its specialized content.
const nodeSchema = new Schema(
  {
    slateId: { type: Schema.Types.ObjectId, ref: "Slate", required: true, index: true },
    type: { type: String, required: true, index: true },
  },
  baseSchemaOptions,
);

nodeSchema.index({ slateId: 1, _id: 1 }, { unique: true });
export type NodeDocument = InferSchemaType<typeof nodeSchema>;
export const NodeModel = model<NodeDocument>("Node", nodeSchema);
