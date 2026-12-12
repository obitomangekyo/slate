import { z } from "zod";
import { EmailInputSchema } from "#/auth";
import {
  DEFAULT_NOTE_COLOR,
  MAX_EDGE_LABEL_LENGTH,
  MAX_NOTE_CONTENT_LENGTH,
  MAX_SLATE_TITLE_LENGTH,
  MIN_NOTE_DIMENSIONS,
  MIN_SLATE_TITLE_LENGTH,
} from "#/constants";

// Shared shapes keep slate data consistent between the browser and API.
export const PointSchema = z.object({
  x: z.number(),
  y: z.number(),
});

export type Point = z.infer<typeof PointSchema>;

// Slate snapshots also accept dimensions saved before the editor minimum grew.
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

// Every slate item has a generic identity and belongs to a slate through this record.
export const NodeSchema = z.object({
  id: z.string().min(1),
  slateId: z.string().min(1),
  type: z.string().min(1),
});
export type Node = z.infer<typeof NodeSchema>;

// A note node is the joined slate shape: note details plus its slate-owned position.
export const SlateNoteNodeSchema = z.object({
  id: z.string().min(1),
  slateId: z.string().min(1),
  type: z.literal("note"),
  content: z.string().max(MAX_NOTE_CONTENT_LENGTH),
  position: PointSchema,
  dimensions: DimensionsSchema,
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default(DEFAULT_NOTE_COLOR),
  votes: z.array(z.string()),
  version: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});

export type SlateNoteNode = z.infer<typeof SlateNoteNodeSchema>;

// Persisted/API records follow ownership: notes carry authored state, placements carry slate state.
export const NoteSchema = z.object({
  nodeId: z.string().min(1),
  content: z.string().max(MAX_NOTE_CONTENT_LENGTH),
  dimensions: DimensionsSchema,
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default(DEFAULT_NOTE_COLOR),
  votes: z.array(z.string()),
  collaborationGeneration: z.number().int().nonnegative(),
  version: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});
export type Note = z.infer<typeof NoteSchema>;

export const SlatePlacementSchema = z.object({
  id: z.string().min(1),
  slateId: z.string().min(1),
  nodeId: z.string().min(1),
  position: PointSchema,
  version: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});
export type SlatePlacement = z.infer<typeof SlatePlacementSchema>;

// Other node types can be placed on a slate without note-specific content.
export const GenericSlateNodeSchema = NodeSchema.extend({
  position: PointSchema,
  version: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
}).refine((node) => node.type !== "note");

export const SlateNodeSchema = z.union([SlateNoteNodeSchema, GenericSlateNodeSchema]);
export type SlateNode = z.infer<typeof SlateNodeSchema>;

// The server validates the full union; the slate uses this type guard to dispatch rendering.
export function isSlateNote(node: SlateNode): node is SlateNoteNode {
  return node.type === "note";
}

// Join normalized records at the slate boundary; slate code still renders notes today.
export function joinSlateNodes(
  nodes: Node[],
  notes: Note[],
  placements: SlatePlacement[],
): SlateNode[] {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const notesById = new Map(notes.map((note) => [note.nodeId, note]));
  return placements.flatMap((placement) => {
    const node = nodesById.get(placement.nodeId);
    if (!node) return [];
    if (node.type === "note") {
      const note = notesById.get(node.id);
      if (!note) return [];
      return [
        {
          id: node.id,
          slateId: node.slateId,
          type: "note",
          content: note.content,
          position: placement.position,
          dimensions: note.dimensions,
          color: note.color ?? DEFAULT_NOTE_COLOR,
          votes: note.votes,
          version: placement.version,
          updatedAt: placement.updatedAt,
        },
      ];
    }
    return [
      {
        id: node.id,
        slateId: node.slateId,
        type: node.type,
        position: placement.position,
        version: placement.version,
        updatedAt: placement.updatedAt,
      },
    ];
  });
}

// Edges reference generic node IDs instead of copying node data.
export const SlateEdgeSchema = z.object({
  id: z.string().min(1),
  slateId: z.string().min(1),
  sourceNodeId: z.string().min(1),
  targetNodeId: z.string().min(1),
  // Match the database model, which also removes surrounding spaces from edge labels.
  label: z.string().trim().max(MAX_EDGE_LABEL_LENGTH).optional(),
});

export type SlateEdge = z.infer<typeof SlateEdgeSchema>;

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
  nodes: z.array(SlateNodeSchema),
  edges: z.array(SlateEdgeSchema),
});

export type SlateDetail = z.infer<typeof SlateDetailSchema>;

// Activity rows describe saved changes in words suitable for the slate history panel.
export const SlateActivitySchema = z.object({
  id: z.string(),
  actorId: z.string(),
  actorName: z.string(),
  action: z.enum([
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
export type SlateActivity = z.infer<typeof SlateActivitySchema>;

// Socket acknowledgements return the exact slate effect so the initiating view can update at once.
export const SlateUndoResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("slate"),
    node: SlateNoteNodeSchema,
    message: z.string(),
  }),
  z.object({ kind: z.literal("deleted"), nodeId: z.string(), message: z.string() }),
  z.object({
    kind: z.literal("edge"),
    edge: SlateEdgeSchema.nullable(),
    edgeId: z.string(),
    message: z.string(),
  }),
]);
export type SlateUndoResult = z.infer<typeof SlateUndoResultSchema>;

export const SlateMutationSchema = z.discriminatedUnion("entity", [
  // Keep saves small and reject empty edits before they reach the slate history.
  z.object({
    entity: z.literal("slate"),
    mutationId: z.string().min(1),
    change: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("create"),
        note: NoteSchema.omit({
          votes: true,
          collaborationGeneration: true,
          version: true,
          updatedAt: true,
        }).extend({ dimensions: NoteDimensionsInputSchema }),
        placement: z.object({
          slateId: z.string().min(1),
          nodeId: z.string().min(1),
          position: PointSchema,
        }),
      }),
      z
        .object({
          kind: z.literal("update"),
          nodeId: z.string().min(1),
          version: z.number().int().nonnegative(),
          noteChanges: z.object({
            content: z.string().optional(),
            color: z
              .string()
              .regex(/^#[0-9a-fA-F]{6}$/)
              .nullable()
              .optional(),
            position: PointSchema.optional(),
            dimensions: NoteDimensionsInputSchema.optional(),
          }),
          placementChanges: z.object({ position: PointSchema }).optional(),
        })
        .refine(
          (value) =>
            Object.keys(value.noteChanges).length > 0 || value.placementChanges !== undefined,
        ),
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
      z.object({ kind: z.literal("create"), edge: SlateEdgeSchema }),
      z.object({
        kind: z.literal("update"),
        edgeId: z.string().min(1),
        label: z.string().trim().max(MAX_EDGE_LABEL_LENGTH).nullable(),
      }),
      z.object({ kind: z.literal("delete"), edgeId: z.string().min(1) }),
    ]),
  }),
]);
export type SlateMutation = z.infer<typeof SlateMutationSchema>;

export const SlateSummarySchema = SlateMetaSchema.extend({
  createdAt: z.iso.datetime(),
  nodeCount: z.number().int().nonnegative(),
  previewNodes: z.array(
    z.object({
      id: z.string(),
      content: z.string(),
      position: PointSchema,
      dimensions: DimensionsSchema,
      color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .default(DEFAULT_NOTE_COLOR),
    }),
  ),
});

export type SlateSummary = z.infer<typeof SlateSummarySchema>;

export const SlatePageSchema = z.object({
  slates: z.array(SlateSummarySchema),
  nextCursor: z.string().nullable(),
});

export type SlatePage = z.infer<typeof SlatePageSchema>;
