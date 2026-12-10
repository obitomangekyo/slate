import { z } from "zod";
import { EmailInputSchema } from "#/auth";
import {
  MAX_EDGE_LABEL_LENGTH,
  MAX_NOTE_CONTENT_LENGTH,
  MAX_SLATE_TITLE_LENGTH,
  MIN_NOTE_DIMENSIONS,
  MIN_SLATE_TITLE_LENGTH,
  NODE_TONES,
} from "#/constants";

// Shared shapes keep canvas data consistent between the browser and API.
export const PointSchema = z.object({
  x: z.number(),
  y: z.number(),
});

export type Point = z.infer<typeof PointSchema>;

// Canvas snapshots also accept dimensions saved before the editor minimum grew.
export const DimensionsSchema = z.object({
  // Preserve historical saved notes; new size changes use NoteDimensionsInputSchema.
  width: z.number().min(160),
  height: z.number().min(110),
});

export type Dimensions = z.infer<typeof DimensionsSchema>;

export const NoteDimensionsInputSchema = z.object({
  width: z.number().min(MIN_NOTE_DIMENSIONS.width),
  height: z.number().min(MIN_NOTE_DIMENSIONS.height),
});

export const NodeToneSchema = z.enum(NODE_TONES);

export type NodeTone = z.infer<typeof NodeToneSchema>;

// This is the data shape sent between the canvas, API, and database layer.
export const CanvasNodeSchema = z.object({
  id: z.string().min(1),
  slateId: z.string().min(1),
  type: z.literal("note"),
  content: z.string().max(MAX_NOTE_CONTENT_LENGTH),
  position: PointSchema,
  dimensions: DimensionsSchema,
  tone: NodeToneSchema,
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  votes: z.array(z.string()),
  version: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});

export type CanvasNode = z.infer<typeof CanvasNodeSchema>;

// Edges reference note IDs instead of copying note contents.
export const CanvasEdgeSchema = z.object({
  id: z.string().min(1),
  slateId: z.string().min(1),
  sourceNodeId: z.string().min(1),
  targetNodeId: z.string().min(1),
  // Match the database model, which also removes surrounding spaces from edge labels.
  label: z.string().trim().max(MAX_EDGE_LABEL_LENGTH).optional(),
});

export type CanvasEdge = z.infer<typeof CanvasEdgeSchema>;

// Slate metadata is the small summary used in lists and navigation.
export const SlateMetaSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(MAX_SLATE_TITLE_LENGTH),
  starred: z.boolean(),
  isPublic: z.boolean(),
  updatedAt: z.iso.datetime(),
});

export type SlateMeta = z.infer<typeof SlateMetaSchema>;

export const CreateSlateInputSchema = z.object({
  title: z.string().trim().min(1).max(MAX_SLATE_TITLE_LENGTH).optional(),
  isPublic: z.boolean().optional(),
});

export type CreateSlateInput = z.infer<typeof CreateSlateInputSchema>;

export const UpdateSlateInputSchema = z
  .object({
    title: z.string().trim().min(MIN_SLATE_TITLE_LENGTH).max(MAX_SLATE_TITLE_LENGTH).optional(),
    isPublic: z.boolean().optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "Change at least one slate setting.");
export type UpdateSlateInput = z.infer<typeof UpdateSlateInputSchema>;

export const InviteSlateCollaboratorSchema = z.object({
  // Use the same trim-and-lowercase rule as registration and login.
  email: EmailInputSchema,
  role: z.enum(["editor", "viewer"]),
});
export type InviteSlateCollaborator = z.infer<typeof InviteSlateCollaboratorSchema>;

export const InviteSlateCollaboratorsInputSchema = z
  .array(InviteSlateCollaboratorSchema)
  .min(1)
  .max(20);
export type InviteSlateCollaboratorsInput = z.infer<typeof InviteSlateCollaboratorsInputSchema>;

export const UpdateSlateCollaboratorRoleSchema = z.object({ role: z.enum(["editor", "viewer"]) });
export type UpdateSlateCollaboratorRole = z.infer<typeof UpdateSlateCollaboratorRoleSchema>;

export const InviteSlateCollaboratorResultSchema = InviteSlateCollaboratorSchema.extend({
  sent: z.boolean(),
  reason: z.string().optional(),
});
export type InviteSlateCollaboratorResult = z.infer<typeof InviteSlateCollaboratorResultSchema>;

export const SlateDetailSchema = SlateMetaSchema.extend({
  ownerId: z.string().min(1),
  collaborators: z.array(
    z.object({
      userId: z.string().min(1),
      name: z.string().optional(),
      role: z.enum(["editor", "viewer"]),
    }),
  ),
  nodes: z.array(CanvasNodeSchema),
  edges: z.array(CanvasEdgeSchema),
});

export type SlateDetail = z.infer<typeof SlateDetailSchema>;

// Activity rows describe saved changes in words suitable for the board history panel.
export const BoardActivitySchema = z.object({
  id: z.string(),
  actorId: z.string(),
  actorName: z.string(),
  action: z.enum([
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
  ]),
  nodeId: z.string(),
  summary: z.string(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  nodeVersion: z.number().nullable(),
  undoneAt: z.iso.datetime().nullable(),
  historyAction: z.enum(["undo", "redo"]).nullable().optional(),
  targetActivityId: z.string().nullable().optional(),
  redoAvailable: z.boolean().optional(),
  createdAt: z.iso.datetime(),
});
export type BoardActivity = z.infer<typeof BoardActivitySchema>;

// Socket acknowledgements return the exact board effect so the initiating view can update at once.
export const BoardUndoResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("node"), node: CanvasNodeSchema, message: z.string() }),
  z.object({ kind: z.literal("deleted"), nodeId: z.string(), message: z.string() }),
  z.object({
    kind: z.literal("edge"),
    edge: CanvasEdgeSchema.nullable(),
    edgeId: z.string(),
    message: z.string(),
  }),
]);
export type BoardUndoResult = z.infer<typeof BoardUndoResultSchema>;

export const BoardMutationSchema = z.discriminatedUnion("entity", [
  // Keep saves small and reject empty edits before they reach the board history.
  z.object({
    entity: z.literal("node"),
    mutationId: z.string().min(1),
    change: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("create"),
        node: CanvasNodeSchema.omit({ version: true, updatedAt: true }).extend({
          id: z.string().min(1),
          dimensions: NoteDimensionsInputSchema,
        }),
      }),
      z.object({
        kind: z.literal("update"),
        nodeId: z.string().min(1),
        version: z.number().int().nonnegative(),
        changes: z
          .object({
            content: z.string().optional(),
            tone: NodeToneSchema.optional(),
            color: z
              .string()
              .regex(/^#[0-9a-fA-F]{6}$/)
              .nullable()
              .optional(),
            position: PointSchema.optional(),
            dimensions: NoteDimensionsInputSchema.optional(),
          })
          .refine((value) => Object.keys(value).length > 0),
      }),
      z.object({
        kind: z.literal("delete"),
        nodeId: z.string().min(1),
        version: z.number().int().nonnegative(),
      }),
    ]),
  }),
  z.object({
    entity: z.literal("edge"),
    mutationId: z.string().min(1),
    // Connections are one-way: these actions create, rename, or remove an arrow.
    change: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("create"), edge: CanvasEdgeSchema }),
      z.object({
        kind: z.literal("update"),
        edgeId: z.string().min(1),
        label: z.string().trim().max(MAX_EDGE_LABEL_LENGTH).nullable(),
      }),
      z.object({ kind: z.literal("delete"), edgeId: z.string().min(1) }),
    ]),
  }),
]);
export type BoardMutation = z.infer<typeof BoardMutationSchema>;

export const SlateSummarySchema = SlateMetaSchema.extend({
  createdAt: z.iso.datetime(),
  nodeCount: z.number().int().nonnegative(),
  previewNodes: z.array(
    z.object({
      id: z.string(),
      content: z.string(),
      position: PointSchema,
      dimensions: DimensionsSchema,
      tone: NodeToneSchema,
      color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
    }),
  ),
});

export type SlateSummary = z.infer<typeof SlateSummarySchema>;

export const SlatePageSchema = z.object({
  slates: z.array(SlateSummarySchema),
  nextCursor: z.string().nullable(),
});

export type SlatePage = z.infer<typeof SlatePageSchema>;
