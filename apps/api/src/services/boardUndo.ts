import {
  CanvasEdgeSchema,
  CanvasNodeSchema,
  DEFAULT_NOTE_DIMENSIONS,
  NodeToneSchema,
} from "@slate/shared";
import { Types } from "mongoose";
import { z } from "zod";
import { HttpError } from "#/lib/httpErrors";
import { BoardActivityModel } from "#/models/boardActivity";
import { CanvasEdgeModel } from "#/models/edge";
import { CanvasNodeModel } from "#/models/node";

const UndoSnapshot = z.object({
  content: z.string(),
  tone: NodeToneSchema,
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
  position: z.object({ x: z.number(), y: z.number() }),
  dimensions: z.object({ width: z.number(), height: z.number() }).optional(),
});
const EdgeSnapshotSchema = CanvasEdgeSchema;
type EdgeSnapshot = z.infer<typeof EdgeSnapshotSchema>;

export type BoardUndoResult =
  | { kind: "node"; node: z.infer<typeof CanvasNodeSchema>; message: string }
  | { kind: "deleted"; nodeId: string; message: string }
  | {
      kind: "edge";
      edge: z.infer<typeof CanvasEdgeSchema> | null;
      edgeId: string;
      message: string;
    };

// Undo and redo share the same activity timeline, so the server chooses the next stack item.
export async function stepBoardHistory(
  slateId: string,
  direction: "undo" | "redo",
  actor: { id: string; name: string },
): Promise<BoardUndoResult | null> {
  const activity = await BoardActivityModel.findOne(
    direction === "undo"
      ? { slateId, historyAction: null, undoneAt: null }
      : { slateId, historyAction: "undo", redoAvailable: true },
  ).sort({ createdAt: -1, _id: -1 });
  if (!activity) return null;
  return undoBoardActivity(slateId, activity._id.toString(), actor);
}

function edgeMatches(
  current: {
    _id: Types.ObjectId;
    sourceNodeId: Types.ObjectId;
    targetNodeId: Types.ObjectId;
    label?: string | null;
  } | null,
  snapshot: EdgeSnapshot,
) {
  return Boolean(
    current &&
      current._id.toString() === snapshot.id &&
      current.sourceNodeId.toString() === snapshot.sourceNodeId &&
      current.targetNodeId.toString() === snapshot.targetNodeId &&
      (current.label ?? undefined) === snapshot.label,
  );
}

// Reverse one saved action and append that reversal as another activity entry.
export async function undoBoardActivity(
  slateId: string,
  activityId: string,
  actor: { id: string; name: string },
): Promise<BoardUndoResult> {
  const activity = await BoardActivityModel.findOne({
    _id: activityId,
    slateId,
  });
  if (!activity) throw new HttpError(404, "Activity not found");
  if (activity.undoneAt) throw new HttpError(409, "This change has already been undone.");
  const isRedo = activity.historyAction === "undo";
  const targetActivity =
    isRedo && activity.targetActivityId
      ? await BoardActivityModel.findOne({ _id: activity.targetActivityId, slateId })
      : activity;
  if (!targetActivity) throw new HttpError(409, "This history step is no longer available.");

  if (activity.action.startsWith("edge.")) {
    // Compare with the saved version first so undo does not erase a newer edit.
    // Undo restores the earlier connection snapshot; redo restores the later one.
    const desired = (isRedo ? targetActivity.after : targetActivity.before) as EdgeSnapshot | null;
    const expected = (isRedo ? targetActivity.before : targetActivity.after) as EdgeSnapshot | null;
    const edgeId = desired?.id ?? expected?.id;
    if (!edgeId) throw new HttpError(409, "This connection has no saved snapshot.");
    const current = await CanvasEdgeModel.findOne({ _id: edgeId, slateId }).lean();
    if ((expected && !edgeMatches(current, expected)) || (!expected && current)) {
      // Refuse to overwrite later edits; the user can undo those first.
      throw new HttpError(
        409,
        "This connection changed after that action. Undo newer changes first.",
      );
    }
    if (!desired) {
      await CanvasEdgeModel.deleteOne({ _id: edgeId, slateId });
    } else {
      const endpoints = await CanvasNodeModel.countDocuments({
        slateId,
        _id: { $in: [desired.sourceNodeId, desired.targetNodeId] },
      });
      if (endpoints !== 2) throw new HttpError(409, "The connection's notes no longer exist.");
      await CanvasEdgeModel.updateOne(
        { _id: edgeId, slateId },
        {
          $set: {
            sourceNodeId: desired.sourceNodeId,
            targetNodeId: desired.targetNodeId,
            ...(desired.label ? { label: desired.label } : {}),
          },
          $setOnInsert: { slateId },
          $unset: desired.label ? {} : { label: 1 },
        },
        { upsert: true, runValidators: true },
      );
    }
    await finishHistoryStep(activity, targetActivity, isRedo, actor.id);
    await BoardActivityModel.create({
      slateId,
      actorId: actor.id,
      actorName: actor.name,
      action: activity.action,
      nodeId: desired?.sourceNodeId ?? expected?.sourceNodeId ?? activity.nodeId,
      summary: historyStepSummary(isRedo, targetActivity),
      before: expected,
      after: desired,
      nodeVersion: null,
      historyAction: isRedo ? "redo" : "undo",
      targetActivityId: targetActivity._id.toString(),
      redoAvailable: !isRedo,
    });
    return {
      kind: "edge",
      edge: desired ? CanvasEdgeSchema.parse(desired) : null,
      edgeId,
      message: isRedo ? "Connection change redone." : "Connection change undone.",
    };
  }

  if (activity.action === "note.deleted") {
    // The deletion record contains the note and its attached lines, not just the note text.
    const noteDeletion = activity.before as { node?: unknown; edges?: unknown } | null;
    const restored = CanvasNodeSchema.safeParse(noteDeletion?.node ?? activity.before);
    if (!restored.success) {
      throw new HttpError(409, "This deleted note cannot be restored from its saved history.");
    }
    if (await CanvasNodeModel.exists({ _id: activity.nodeId, slateId })) {
      throw new HttpError(409, "A note with this ID already exists.");
    }
    const snapshot = restored.data;
    const created = await CanvasNodeModel.create({
      _id: activity.nodeId,
      slateId,
      type: "note",
      content: snapshot.content,
      position: snapshot.position,
      dimensions: snapshot.dimensions ?? DEFAULT_NOTE_DIMENSIONS,
      tone: snapshot.tone,
      ...(snapshot.color && { color: snapshot.color }),
      votes: snapshot.votes,
      version: snapshot.version + 1,
      updatedBy: actor.id,
    });
    const attachedEdges = z.array(CanvasEdgeSchema).safeParse(noteDeletion?.edges ?? []);
    if (attachedEdges.success) {
      // Recreate the deleted note's connections only after the note itself exists again.
      await Promise.all(
        attachedEdges.data.map((edge) =>
          CanvasEdgeModel.updateOne(
            { _id: edge.id, slateId },
            {
              $set: {
                sourceNodeId: edge.sourceNodeId,
                targetNodeId: edge.targetNodeId,
                ...(edge.label ? { label: edge.label } : {}),
              },
              $setOnInsert: { slateId },
              $unset: edge.label ? {} : { label: 1 },
            },
            { upsert: true, runValidators: true },
          ),
        ),
      );
    }
    await finishHistoryStep(activity, targetActivity, isRedo, actor.id);
    await BoardActivityModel.create({
      slateId,
      actorId: actor.id,
      actorName: actor.name,
      action: "note.restored",
      nodeId: activity.nodeId,
      summary: historyStepSummary(isRedo, targetActivity),
      before: null,
      after: snapshotFor(created),
      nodeVersion: created.version,
      historyAction: isRedo ? "redo" : "undo",
      targetActivityId: targetActivity._id.toString(),
      redoAvailable: !isRedo,
    });
    return { kind: "node", node: toCanvasNode(created), message: "Deleted note restored." };
  }

  if (activity.action === "note.created" || activity.action === "note.restored") {
    const original = UndoSnapshot.safeParse(activity.after);
    if (!original.success)
      throw new HttpError(409, "This note creation has no restorable snapshot.");
    const noteFilter = { _id: new Types.ObjectId(activity.nodeId), slateId };
    const current = await CanvasNodeModel.findOne(noteFilter).lean();
    if (!current || !snapshotMatches(current, original.data)) {
      throw new HttpError(409, "This note has new changes. Undo those first before removing it.");
    }
    const deleted = await CanvasNodeModel.deleteOne({ ...noteFilter, version: current.version });
    if (deleted.deletedCount !== 1) {
      throw new HttpError(409, "This note changed again. Refresh the board and try once more.");
    }
    await CanvasEdgeModel.deleteMany({
      slateId,
      $or: [{ sourceNodeId: activity.nodeId }, { targetNodeId: activity.nodeId }],
    });
    await finishHistoryStep(activity, targetActivity, isRedo, actor.id);
    await BoardActivityModel.create({
      slateId,
      actorId: actor.id,
      actorName: actor.name,
      action: "note.deleted",
      nodeId: activity.nodeId,
      summary: historyStepSummary(isRedo, targetActivity),
      before: fullSnapshot(current),
      after: null,
      nodeVersion: current.version,
      historyAction: isRedo ? "redo" : "undo",
      targetActivityId: targetActivity._id.toString(),
      redoAvailable: !isRedo,
    });
    return { kind: "deleted", nodeId: activity.nodeId, message: "Note creation undone." };
  }

  const before = UndoSnapshot.safeParse(activity.before);
  const after = UndoSnapshot.safeParse(activity.after);
  if (!before.success || !after.success)
    throw new HttpError(409, "This change has no restorable snapshot.");
  const noteFilter = { _id: new Types.ObjectId(activity.nodeId), slateId };
  const latest = await CanvasNodeModel.findOne(noteFilter).lean();
  if (!latest || !changedValuesStillMatch(latest, after.data, before.data)) {
    throw new HttpError(
      409,
      "Someone changed the same part of this note. Undo their newer change first.",
    );
  }

  const changes = changedFields(before.data, after.data);
  const result = await CanvasNodeModel.updateOne(
    { ...noteFilter, version: latest.version },
    { $set: { ...changes, updatedBy: actor.id }, $inc: { version: 1 } },
  );
  if (result.modifiedCount !== 1) {
    throw new HttpError(
      409,
      "This note changed after that action. Its history cannot be safely undone.",
    );
  }
  await finishHistoryStep(activity, targetActivity, isRedo, actor.id);
  await BoardActivityModel.create({
    slateId,
    actorId: actor.id,
    actorName: actor.name,
    action: activity.action,
    nodeId: activity.nodeId,
    summary: historyStepSummary(isRedo, targetActivity),
    before: after.data,
    after: before.data,
    nodeVersion: latest.version + 1,
    historyAction: isRedo ? "redo" : "undo",
    targetActivityId: targetActivity._id.toString(),
    redoAvailable: !isRedo,
  });
  const updated = await CanvasNodeModel.findOne(noteFilter).lean();
  if (!updated) throw new HttpError(409, "The note was removed before the undo finished.");
  return { kind: "node", node: toCanvasNode(updated), message: "Change undone." };
}

function historyStepSummary(
  isRedo: boolean,
  target: { summary: string; actorName: string; action: string },
) {
  if (isRedo) return `redid ${target.summary.replace(/^undid /, "")}`;
  if (target.action === "note.deleted") return `undid ${target.actorName}'s note deletion`;
  return `undid ${target.summary}`;
}

async function finishHistoryStep(
  activity: Awaited<ReturnType<typeof BoardActivityModel.findOne>> & {},
  targetActivity: Awaited<ReturnType<typeof BoardActivityModel.findOne>> & {},
  isRedo: boolean,
  actorId: string,
) {
  const now = new Date();
  activity.undoneAt = now;
  activity.undoneBy = actorId;
  activity.redoAvailable = false;
  await activity.save();
  if (isRedo) {
    targetActivity.undoneAt = null;
    targetActivity.undoneBy = null;
    await targetActivity.save();
  }
}

function changedFields(before: z.infer<typeof UndoSnapshot>, after: z.infer<typeof UndoSnapshot>) {
  return {
    ...(before.content !== after.content && { content: before.content }),
    ...(before.tone !== after.tone && { tone: before.tone }),
    ...(before.color !== after.color && { color: before.color ?? null }),
    ...((before.position.x !== after.position.x || before.position.y !== after.position.y) && {
      position: before.position,
    }),
    ...(before.dimensions &&
      after.dimensions &&
      (before.dimensions.width !== after.dimensions.width ||
        before.dimensions.height !== after.dimensions.height) && {
        dimensions: before.dimensions,
      }),
  };
}

function snapshotMatches(
  node: {
    content: string;
    tone: string;
    color?: string | null;
    position?: { x: number; y: number } | null;
    dimensions?: { width: number; height: number } | null;
  },
  snapshot: z.infer<typeof UndoSnapshot>,
) {
  if (!node.position) return false;
  return (
    node.content === snapshot.content &&
    node.tone === snapshot.tone &&
    (node.color ?? undefined) === (snapshot.color ?? undefined) &&
    node.position.x === snapshot.position.x &&
    node.position.y === snapshot.position.y &&
    (!snapshot.dimensions ||
      (node.dimensions?.width === snapshot.dimensions.width &&
        node.dimensions?.height === snapshot.dimensions.height))
  );
}

function changedValuesStillMatch(
  node: {
    content: string;
    tone: string;
    color?: string | null;
    position?: { x: number; y: number } | null;
    dimensions?: { width: number; height: number } | null;
  },
  after: z.infer<typeof UndoSnapshot>,
  before: z.infer<typeof UndoSnapshot>,
) {
  if (!node.position) return false;
  if (before.content !== after.content && node.content !== after.content) return false;
  if (before.tone !== after.tone && node.tone !== after.tone) return false;
  if (before.color !== after.color && (node.color ?? undefined) !== (after.color ?? undefined))
    return false;
  if (
    (before.position.x !== after.position.x || before.position.y !== after.position.y) &&
    (node.position.x !== after.position.x || node.position.y !== after.position.y)
  )
    return false;
  if (
    before.dimensions &&
    after.dimensions &&
    node.dimensions &&
    (before.dimensions.width !== after.dimensions.width ||
      before.dimensions.height !== after.dimensions.height) &&
    (node.dimensions.width !== after.dimensions.width ||
      node.dimensions.height !== after.dimensions.height)
  )
    return false;
  return true;
}

function snapshotFor(node: {
  content: string;
  tone: string;
  color?: string | null;
  position?: { x: number; y: number } | null;
  dimensions?: { width: number; height: number } | null;
}) {
  return {
    content: node.content,
    tone: node.tone,
    color: node.color ?? undefined,
    position: node.position,
    dimensions: node.dimensions,
  };
}

function fullSnapshot(node: {
  _id: Types.ObjectId;
  slateId: Types.ObjectId;
  type: "note";
  content: string;
  position?: { x: number; y: number } | null;
  dimensions?: { width: number; height: number } | null;
  tone: "citron" | "clay" | "mineral" | "paper";
  color?: string | null;
  votes: string[];
  version: number;
  updatedAt: Date;
}) {
  return {
    id: node._id.toString(),
    slateId: node.slateId.toString(),
    type: node.type,
    content: node.content,
    position: node.position,
    dimensions: node.dimensions,
    tone: node.tone,
    ...(node.color && { color: node.color }),
    votes: node.votes,
    version: node.version,
    updatedAt: node.updatedAt.toISOString(),
  };
}

function toCanvasNode(node: {
  _id: Types.ObjectId;
  slateId: Types.ObjectId;
  type: "note";
  content: string;
  position?: { x: number; y: number } | null;
  dimensions?: { width: number; height: number } | null;
  tone: "citron" | "clay" | "mineral" | "paper";
  color?: string | null;
  votes: string[];
  version: number;
  updatedAt: Date;
}) {
  return CanvasNodeSchema.parse({
    id: node._id.toString(),
    slateId: node.slateId.toString(),
    type: node.type,
    content: node.content,
    position: node.position,
    dimensions: node.dimensions,
    tone: node.tone,
    ...(node.color && { color: node.color }),
    votes: node.votes,
    version: node.version,
    updatedAt: node.updatedAt.toISOString(),
  });
}
