import { MAX_EDGE_LABEL_LENGTH } from "@slate/shared";
import { type InferSchemaType, model, Schema } from "mongoose";
import { baseSchemaOptions } from "#/models/__base";

// An edge is a labeled connection between slate nodes on one slate.
const edgeSchema = new Schema(
  {
    // The slate ID lets the API load all connections belonging to one slate.
    slateId: { type: Schema.Types.ObjectId, ref: "Slate", required: true, index: true },
    // Endpoints use generic node IDs; the label is optional text on the line.
    sourceNodeId: { type: Schema.Types.ObjectId, required: true },
    targetNodeId: { type: Schema.Types.ObjectId, required: true },
    label: { type: String, trim: true, maxlength: MAX_EDGE_LABEL_LENGTH },
  },
  baseSchemaOptions,
);

export type SlateEdgeDocument = InferSchemaType<typeof edgeSchema>;
export const SlateEdgeModel = model<SlateEdgeDocument>("SlateEdge", edgeSchema);
