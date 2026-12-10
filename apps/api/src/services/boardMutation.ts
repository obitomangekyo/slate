import {
  type BoardMutation,
  BoardMutationSchema,
  CanvasEdgeSchema,
  CanvasNodeSchema,
} from "@slate/shared";
import { Types } from "mongoose";
import { HttpError } from "#/lib/httpErrors";
import { BoardActivityModel } from "#/models/boardActivity";
import { CanvasEdgeModel } from "#/models/edge";
import { CanvasNodeModel } from "#/models/node";
import { SlateModel } from "#/models/slate";
import { publishBoardMutation } from "#/services/boardRealtime";

export type BoardMutationResult = {
  mutationId: string;
  node?: ReturnType<typeof CanvasNodeSchema.parse>;
  version?: number;
  updatedAt?: string;
  edge?: ReturnType<typeof CanvasEdgeSchema.parse> | null;
  deletedNodeId?: string;
  deletedEdgeId?: string;
};

export async function applyBoardMutationOnSlate(
  slateId: string,
  input: BoardMutation,
  actor: { id: string; name: string },
): Promise<BoardMutationResult> {
  // Socket.IO and HTTP use this same path, so both ways of saving follow identical rules.
  return applyOnSlate(BoardMutationSchema.parse(input), actor, slateId);
}

async function applyOnSlate(
  mutation: BoardMutation,
  actor: { id: string; name: string },
  slateId: string,
): Promise<BoardMutationResult> {
  const mutationId = mutation.mutationId;
  if (!Types.ObjectId.isValid(slateId)) throw new HttpError(400, "Invalid board ID.");
  const slate = await SlateModel.findById(slateId).select("ownerId collaborators").lean();
  if (!slate) throw new HttpError(404, "Board not found.");
  if (
    slate.ownerId !== actor.id &&
    !slate.collaborators.some((member) => member.userId === actor.id && member.role === "editor")
  ) {
    throw new HttpError(403, "Editor permissions required.");
  }
  // A retry with the same ID gets the first result instead of repeating the change.
  const prior = await BoardActivityModel.findOne({ slateId, actorId: actor.id, mutationId }).lean();
  if (prior?.mutationResult) return prior.mutationResult as BoardMutationResult;

  let action:
    | "note.created"
    | "note.edited"
    | "note.moved"
    | "note.tone_changed"
    | "note.resized"
    | "note.deleted"
    | "edge.created"
    | "edge.updated"
    | "edge.deleted";
  let nodeId: string;
  let summary: string;
  let before: unknown = null;
  let after: unknown = null;
  let nodeVersion: number | null = null;
  const result: BoardMutationResult = { mutationId };
  let node: ReturnType<typeof CanvasNodeSchema.parse> | undefined;
  let edge: ReturnType<typeof CanvasEdgeSchema.parse> | null | undefined;

  if (mutation.entity === "node") {
    const change = mutation.change;
    if (change.kind === "create") {
      if (!Types.ObjectId.isValid(change.node.id)) throw new HttpError(400, "Invalid note ID.");
      if (change.node.slateId !== slateId)
        throw new HttpError(400, "Note belongs to another board.");
      const created = await CanvasNodeModel.create({
        _id: new Types.ObjectId(change.node.id),
        slateId,
        type: "note",
        content: change.node.content,
        position: change.node.position,
        dimensions: change.node.dimensions,
        tone: change.node.tone,
        ...(change.node.color && { color: change.node.color }),
        votes: [],
        version: 0,
        updatedBy: actor.id,
      });
      node = CanvasNodeSchema.parse({
        id: created._id.toString(),
        slateId,
        type: created.type,
        content: created.content,
        position: created.position,
        dimensions: created.dimensions,
        tone: created.tone,
        ...(created.color && { color: created.color }),
        votes: created.votes,
        version: created.version,
        updatedAt: created.updatedAt.toISOString(),
      });
      action = "note.created";
      nodeId = node.id;
      summary = "created a note";
      after = node;
      nodeVersion = node.version;
      result.node = node;
    } else if (change.kind === "update") {
      if (!Types.ObjectId.isValid(change.nodeId)) throw new HttpError(400, "Invalid note ID.");
      const current = await CanvasNodeModel.findOne({
        _id: change.nodeId,
        slateId,
        version: change.version,
      }).lean();
      if (!current)
        throw new HttpError(409, "This note changed elsewhere. Refresh the board and try again.");
      const updated = await CanvasNodeModel.findOneAndUpdate(
        { _id: change.nodeId, slateId, version: change.version },
        { $set: { ...change.changes, updatedBy: actor.id }, $inc: { version: 1 } },
        { returnDocument: "after" },
      ).lean();
      if (!updated)
        throw new HttpError(409, "This note changed elsewhere. Refresh the board and try again.");
      node = CanvasNodeSchema.parse({
        id: updated._id.toString(),
        slateId,
        type: updated.type,
        content: updated.content,
        position: updated.position,
        dimensions: updated.dimensions,
        tone: updated.tone,
        ...(updated.color && { color: updated.color }),
        votes: updated.votes,
        version: updated.version,
        updatedAt: updated.updatedAt.toISOString(),
      });
      action =
        change.changes.content !== undefined
          ? "note.edited"
          : change.changes.tone !== undefined || change.changes.color !== undefined
            ? "note.tone_changed"
            : change.changes.position !== undefined
              ? "note.moved"
              : "note.resized";
      summary =
        action === "note.edited"
          ? "edited a note"
          : action === "note.tone_changed"
            ? "changed a note's tone"
            : action === "note.moved"
              ? "moved a note"
              : "resized a note";
      before = {
        content: current.content,
        position: current.position,
        tone: current.tone,
        ...(current.color && { color: current.color }),
        dimensions: current.dimensions,
      };
      after = {
        content: updated.content,
        position: updated.position,
        tone: updated.tone,
        ...(updated.color && { color: updated.color }),
        dimensions: updated.dimensions,
      };
      nodeVersion = updated.version;
      nodeId = change.nodeId;
      result.node = node;
      result.version = node.version;
      result.updatedAt = node.updatedAt;
    } else {
      if (!Types.ObjectId.isValid(change.nodeId)) throw new HttpError(400, "Invalid note ID.");
      // Save attached lines in the history record so undo can bring them back too.
      const attachedEdges = await CanvasEdgeModel.find({
        slateId,
        $or: [{ sourceNodeId: change.nodeId }, { targetNodeId: change.nodeId }],
      }).lean();
      const deleted = await CanvasNodeModel.findOneAndDelete({
        _id: change.nodeId,
        slateId,
        version: change.version,
      }).lean();
      if (!deleted)
        throw new HttpError(409, "This note changed elsewhere. Refresh the board and try again.");
      await CanvasEdgeModel.deleteMany({
        slateId,
        $or: [{ sourceNodeId: change.nodeId }, { targetNodeId: change.nodeId }],
      });
      nodeId = change.nodeId;
      action = "note.deleted";
      summary = "deleted a note";
      nodeVersion = deleted.version;
      before = {
        node: {
          id: deleted._id.toString(),
          slateId,
          type: deleted.type,
          content: deleted.content,
          position: deleted.position,
          dimensions: deleted.dimensions,
          tone: deleted.tone,
          ...(deleted.color && { color: deleted.color }),
          votes: deleted.votes,
          version: deleted.version,
          updatedAt: deleted.updatedAt.toISOString(),
        },
        edges: attachedEdges.map(edgeSnapshot),
      };
      result.deletedNodeId = change.nodeId;
    }
  } else {
    const change = mutation.change;
    if (change.kind === "create") {
      // Reject links to missing notes, links to another board, and duplicate arrows.
      if (
        ![
          change.edge.id,
          change.edge.slateId,
          change.edge.sourceNodeId,
          change.edge.targetNodeId,
        ].every((id) => Types.ObjectId.isValid(id))
      ) {
        throw new HttpError(400, "Invalid connection ID.");
      }
      if (change.edge.slateId !== slateId)
        throw new HttpError(400, "Connection belongs to another board.");
      if (change.edge.sourceNodeId === change.edge.targetNodeId)
        throw new HttpError(400, "A note cannot connect to itself.");
      const endpoints = await CanvasNodeModel.countDocuments({
        slateId,
        _id: { $in: [change.edge.sourceNodeId, change.edge.targetNodeId] },
      });
      if (endpoints !== 2)
        throw new HttpError(400, "Both connection endpoints must be notes on this board.");
      const duplicate = await CanvasEdgeModel.findOne({
        slateId,
        sourceNodeId: change.edge.sourceNodeId,
        targetNodeId: change.edge.targetNodeId,
        _id: { $ne: change.edge.id },
      }).lean();
      if (duplicate)
        throw new HttpError(409, "Those notes are already connected in that direction.");
      const created = await CanvasEdgeModel.findOneAndUpdate(
        { _id: change.edge.id, slateId },
        {
          $setOnInsert: {
            slateId,
            sourceNodeId: change.edge.sourceNodeId,
            targetNodeId: change.edge.targetNodeId,
            ...(change.edge.label && { label: change.edge.label }),
          },
        },
        { upsert: true, returnDocument: "after", runValidators: true },
      ).lean();
      if (
        !created ||
        created.sourceNodeId.toString() !== change.edge.sourceNodeId ||
        created.targetNodeId.toString() !== change.edge.targetNodeId
      ) {
        throw new HttpError(409, "Connection ID is already in use.");
      }
      edge = CanvasEdgeSchema.parse(edgeSnapshot(created));
      action = "edge.created";
      nodeId = edge.sourceNodeId;
      summary = "connected two notes";
      after = edge;
      result.edge = edge;
    } else {
      if (!Types.ObjectId.isValid(change.edgeId))
        throw new HttpError(400, "Invalid connection ID.");
      const current = await CanvasEdgeModel.findOne({ _id: change.edgeId, slateId });
      if (!current) {
        if (change.kind === "delete") return { mutationId, deletedEdgeId: change.edgeId };
        throw new HttpError(404, "Connection not found.");
      }
      before = edgeSnapshot(current);
      nodeId = current.sourceNodeId.toString();
      if (change.kind === "update") {
        current.set("label", change.label || undefined);
        await current.save();
        edge = CanvasEdgeSchema.parse(edgeSnapshot(current));
        action = "edge.updated";
        summary = "updated a connection label";
        after = edge;
        result.edge = edge;
      } else {
        await CanvasEdgeModel.deleteOne({ _id: change.edgeId, slateId });
        action = "edge.deleted";
        summary = "removed a connection";
        result.edge = null;
        result.deletedEdgeId = change.edgeId;
      }
    }
  }

  await BoardActivityModel.updateMany(
    { slateId, historyAction: "undo", redoAvailable: true },
    { $set: { redoAvailable: false } },
  );
  // Store the activity before telling other people the change was accepted.
  if (!action || !nodeId || !summary)
    throw new Error("Board mutation did not produce an activity record.");
  await BoardActivityModel.create({
    slateId,
    actorId: actor.id,
    actorName: actor.name,
    action,
    nodeId,
    summary,
    before,
    after,
    nodeVersion,
    mutationId,
    mutationResult: result,
  });
  await publishBoardMutation(slateId, {
    mutationId,
    ...(node && { node }),
    ...(edge !== undefined && { edge }),
    ...(result.deletedNodeId && { deletedNodeId: result.deletedNodeId }),
    ...(result.deletedEdgeId && { deletedEdgeId: result.deletedEdgeId }),
  });
  return result;
}

function edgeSnapshot(edge: {
  _id: Types.ObjectId;
  slateId: Types.ObjectId;
  sourceNodeId: Types.ObjectId;
  targetNodeId: Types.ObjectId;
  label?: string | null;
}) {
  return {
    id: edge._id.toString(),
    slateId: edge.slateId.toString(),
    sourceNodeId: edge.sourceNodeId.toString(),
    targetNodeId: edge.targetNodeId.toString(),
    ...(edge.label && { label: edge.label }),
  };
}
