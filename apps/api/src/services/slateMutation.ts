import {
  DEFAULT_NOTE_COLOR,
  DEFAULT_NOTE_DIMENSIONS,
  SlateEdgeSchema,
  type SlateMutation,
  SlateMutationSchema,
  SlateNoteNodeSchema,
} from "@slate/shared";
import mongoose, { Types } from "mongoose";
import { HttpError } from "#/lib/httpErrors";
import { type SlateEdgeDocument, SlateEdgeModel } from "#/models/edge";
import { NodeModel } from "#/models/node";
import { NoteModel } from "#/models/note";
import { NoteRevisionModel } from "#/models/noteRevision";
import { SlateModel } from "#/models/slate";
import { SlateActivityModel } from "#/models/slateActivity";
import { SlateHistoryModel } from "#/models/slateHistory";
import { SlatePlacementModel } from "#/models/slatePlacement";
import { recordSlateActivity } from "#/services/recordSlateActivity";
import { publishSlateMutation } from "#/services/slateRealtime";

export type SlateMutationResult = {
  mutationId: string;
  node?: ReturnType<typeof SlateNoteNodeSchema.parse>;
  edge?: ReturnType<typeof SlateEdgeSchema.parse>;
  deletedNodeId?: string;
  deletedEdgeId?: string;
};

type SlateMutationAction =
  | "note.created"
  | "note.edited"
  | "note.moved"
  | "note.color_changed"
  | "note.resized"
  | "note.deleted"
  | "edge.created"
  | "edge.updated"
  | "edge.deleted";

export async function applySlateMutationOnSlate(
  slateId: string,
  input: SlateMutation,
  actor: { id: string; name: string },
): Promise<SlateMutationResult> {
  // Socket.IO and HTTP use this same path, so both ways of saving follow identical rules.
  return applyOnSlate(SlateMutationSchema.parse(input), actor, slateId);
}

async function applyOnSlate(
  mutation: SlateMutation,
  actor: { id: string; name: string },
  slateId: string,
): Promise<SlateMutationResult> {
  const mutationId = mutation.mutationId;
  if (!Types.ObjectId.isValid(slateId)) throw new HttpError(400, "Invalid slate ID.");
  const slate = await SlateModel.findById(slateId).select("ownerId collaborators").lean();
  if (!slate) throw new HttpError(404, "Slate not found.");
  if (
    slate.ownerId !== actor.id &&
    !slate.collaborators.some((member) => member.userId === actor.id && member.role === "editor")
  ) {
    throw new HttpError(403, "Editor permissions required.");
  }
  // A retry with the same ID gets the first result instead of repeating the change.
  const prior = await SlateActivityModel.findOne({ slateId, actorId: actor.id, mutationId }).lean();
  if (prior?.mutationResult) return prior.mutationResult;

  let action: SlateMutationAction;
  let nodeId: string;
  let summary: string;
  let before: unknown = null;
  let after: unknown = null;
  let nodeVersion: number | undefined;
  const result: SlateMutationResult = { mutationId };
  let node: ReturnType<typeof SlateNoteNodeSchema.parse> | undefined;
  let edge: ReturnType<typeof SlateEdgeSchema.parse> | undefined;

  if (mutation.entity === "slate") {
    const change = mutation.change;
    if (change.kind === "create") {
      if (!Types.ObjectId.isValid(change.note.nodeId)) throw new HttpError(400, "Invalid note ID.");
      if (change.placement.slateId !== slateId || change.placement.nodeId !== change.note.nodeId)
        throw new HttpError(400, "Note belongs to another slate.");
      const slateNode = await NodeModel.create({
        _id: new Types.ObjectId(change.note.nodeId),
        slateId,
        type: "note",
      });
      const created = await NoteModel.create({
        nodeId: slateNode._id,
        content: change.note.content,
        dimensions: change.note.dimensions,
        color: change.note.color ?? DEFAULT_NOTE_COLOR,
        votes: [],
        version: 0,
        updatedBy: actor.id,
      });
      const placement = await SlatePlacementModel.create({
        slateId,
        nodeId: created.nodeId,
        position: change.placement.position,
      });
      const initialRevision = await NoteRevisionModel.create({
        slateId,
        nodeId: created.nodeId.toString(),
        actorId: actor.id,
        actorName: actor.name,
        content: created.content,
        color: created.color ?? DEFAULT_NOTE_COLOR,
        dimensions: created.dimensions ?? DEFAULT_NOTE_DIMENSIONS,
      });
      await NoteModel.updateOne(
        { nodeId: created.nodeId },
        { $set: { currentRevisionId: String(initialRevision) } },
      );
      node = SlateNoteNodeSchema.parse({
        id: created.nodeId.toString(),
        slateId,
        type: "note",
        content: created.content,
        position: placement.position,
        dimensions: created.dimensions,
        color: created.color ?? DEFAULT_NOTE_COLOR,
        votes: created.votes,
        version: placement.version,
        updatedAt: created.updatedAt.toISOString(),
      });
      action = "note.created";
      result.node = node;
      nodeId = node.id;
      summary = "created a note";
      after = node;
      nodeVersion = node.version;
    } else if (change.kind === "update") {
      if (!Types.ObjectId.isValid(change.nodeId)) throw new HttpError(400, "Invalid note ID.");
      const update = await applyNoteUpdateAtomically(slateId, change, actor);
      node = update.node;
      action = update.action;
      summary = update.summary;
      before = update.before;
      after = update.after;
      nodeVersion = node.version;
      nodeId = change.nodeId;
      result.node = node;
    } else {
      if (!Types.ObjectId.isValid(change.nodeId)) throw new HttpError(400, "Invalid note ID.");
      // Save attached lines in the history record so undo can bring them back too.
      const attachedEdges = await SlateEdgeModel.find({
        slateId,
        $or: [{ sourceNodeId: change.nodeId }, { targetNodeId: change.nodeId }],
      }).lean();
      const deleted = await NoteModel.findOne({ nodeId: change.nodeId }).lean();
      const deletedPlacement = await SlatePlacementModel.findOneAndDelete({
        nodeId: change.nodeId,
        slateId,
        version: change.version,
      }).lean();
      if (!deleted || !deletedPlacement)
        throw new HttpError(409, "This note changed elsewhere. Refresh the slate and try again.");
      await SlateEdgeModel.deleteMany({
        slateId,
        $or: [{ sourceNodeId: change.nodeId }, { targetNodeId: change.nodeId }],
      });
      nodeId = change.nodeId;
      action = "note.deleted";
      summary = "deleted a note";
      nodeVersion = deletedPlacement.version;
      before = {
        node: {
          id: deleted._id.toString(),
          slateId,
          type: "note",
          content: deleted.content,
          position: deletedPlacement.position,
          dimensions: deleted.dimensions,
          color: deleted.color ?? DEFAULT_NOTE_COLOR,
          votes: deleted.votes,
          version: deletedPlacement.version,
          updatedAt: deleted.updatedAt.toISOString(),
        },
        edges: attachedEdges.map(edgeSnapshot),
      };
      result.deletedNodeId = change.nodeId;
    }
  } else {
    const change = mutation.change;
    if (change.kind === "create") {
      // Reject links to missing notes, links to another slate, and duplicate arrows.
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
        throw new HttpError(400, "Connection belongs to another slate.");
      if (change.edge.sourceNodeId === change.edge.targetNodeId)
        throw new HttpError(400, "A note cannot connect to itself.");
      const endpoints = await SlatePlacementModel.countDocuments({
        slateId,
        nodeId: { $in: [change.edge.sourceNodeId, change.edge.targetNodeId] },
      });
      if (endpoints !== 2)
        throw new HttpError(400, "Both connection endpoints must be notes on this slate.");
      const duplicate = await SlateEdgeModel.findOne({
        slateId,
        sourceNodeId: change.edge.sourceNodeId,
        targetNodeId: change.edge.targetNodeId,
        _id: { $ne: change.edge.id },
      }).lean();
      if (duplicate)
        throw new HttpError(409, "Those notes are already connected in that direction.");
      const created = await SlateEdgeModel.findOneAndUpdate(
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
      edge = SlateEdgeSchema.parse(edgeSnapshot(created));
      action = "edge.created";
      nodeId = edge.sourceNodeId;
      summary = "connected two notes";
      after = edge;
      result.edge = edge;
    } else {
      if (!Types.ObjectId.isValid(change.edgeId))
        throw new HttpError(400, "Invalid connection ID.");
      const current = await SlateEdgeModel.findOne({ _id: change.edgeId, slateId });
      if (!current) {
        if (change.kind === "delete") return { mutationId, deletedEdgeId: change.edgeId };
        throw new HttpError(404, "Connection not found.");
      }
      before = edgeSnapshot(current);
      nodeId = current.sourceNodeId.toString();
      if (change.kind === "update") {
        current.set("label", change.label || undefined);
        await current.save();
        edge = SlateEdgeSchema.parse(edgeSnapshot(current));
        action = "edge.updated";
        summary = "updated a connection label";
        after = edge;
        result.edge = edge;
      } else {
        await SlateEdgeModel.deleteOne({ _id: change.edgeId, slateId });
        action = "edge.deleted";
        summary = "removed a connection";
        result.deletedEdgeId = change.edgeId;
      }
    }
  }

  if (
    action === "note.created" ||
    action === "note.deleted" ||
    action === "note.moved" ||
    action.startsWith("edge.")
  ) {
    await SlateHistoryModel.updateMany(
      { slateId, historyAction: "undo", redoAvailable: true },
      { $set: { redoAvailable: false } },
    );
  }
  // Store the activity before telling other people the change was accepted.
  if (!action || !nodeId || !summary)
    throw new Error("Slate mutation did not produce an activity record.");
  await recordSlateActivity({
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
  await publishSlateMutation(slateId, {
    mutationId,
    ...(result.node && { node: result.node }),
    ...(edge && { edge }),
    ...(result.deletedNodeId && { deletedNodeId: result.deletedNodeId }),
    ...(result.deletedEdgeId && { deletedEdgeId: result.deletedEdgeId }),
  });
  return result;
}

type SlateNoteUpdate = Extract<
  Extract<SlateMutation, { entity: "slate" }>["change"],
  { kind: "update" }
>;

async function applyNoteUpdateAtomically(
  slateId: string,
  change: SlateNoteUpdate,
  actor: { id: string; name: string },
) {
  const session = await mongoose.startSession();
  try {
    const result = await session.withTransaction(async () => {
      const slateNode = await NodeModel.findOne({
        _id: change.nodeId,
        slateId,
        type: "note",
      })
        .session(session)
        .lean();
      const current = slateNode
        ? await NoteModel.findOne({ nodeId: change.nodeId }).session(session).lean()
        : null;
      const currentPlacement = await SlatePlacementModel.findOne({
        nodeId: change.nodeId,
        slateId,
        version: change.version,
      })
        .session(session)
        .lean();
      if (!slateNode || !current || !currentPlacement) {
        throw new HttpError(409, "This note changed elsewhere. Refresh the slate and try again.");
      }

      const { color, ...otherNoteChanges } = change.noteChanges;
      const noteChanges = {
        ...otherNoteChanges,
        ...(color && { color }),
      };
      const hasNoteChanges = Object.keys(noteChanges).length > 0;
      const position = change.placementChanges?.position;
      const updated = hasNoteChanges
        ? await NoteModel.findOneAndUpdate(
            { nodeId: change.nodeId },
            { $set: { ...noteChanges, updatedBy: actor.id }, $inc: { version: 1 } },
            { returnDocument: "after", session },
          ).lean()
        : current;
      const placement = await SlatePlacementModel.findOneAndUpdate(
        { nodeId: change.nodeId, slateId, version: change.version },
        {
          ...(position && { $set: { position } }),
          $inc: { version: 1 },
        },
        { returnDocument: "after", session },
      ).lean();
      if (!updated || !placement) {
        throw new HttpError(409, "This note changed elsewhere. Refresh the slate and try again.");
      }

      if (hasNoteChanges) {
        const revisions = await NoteRevisionModel.create(
          [
            {
              slateId,
              nodeId: change.nodeId,
              actorId: actor.id,
              actorName: actor.name,
              content: updated.content,
              color: updated.color ?? DEFAULT_NOTE_COLOR,
              dimensions: updated.dimensions ?? DEFAULT_NOTE_DIMENSIONS,
              ...(current.currentRevisionId && { sourceRevisionId: current.currentRevisionId }),
            },
          ],
          { session },
        );
        const revision = revisions[0];
        if (!revision) throw new Error("Note revision was not created.");
        const pointerUpdate = await NoteModel.updateOne(
          {
            nodeId: change.nodeId,
            version: updated.version,
            collaborationGeneration: updated.collaborationGeneration ?? 0,
            content: updated.content,
          },
          {
            $set: { currentRevisionId: String(revision._id), historyRedoIds: [] },
            ...(current.currentRevisionId && {
              $push: { historyUndoIds: current.currentRevisionId },
            }),
          },
          { session },
        );
        if (pointerUpdate.modifiedCount !== 1) {
          throw new HttpError(409, "This note changed elsewhere. Refresh the slate and try again.");
        }
      }

      const action: SlateMutationAction =
        position !== undefined
          ? "note.moved"
          : noteChanges.content !== undefined
            ? "note.edited"
            : noteChanges.color !== undefined
              ? "note.color_changed"
              : "note.resized";
      const summary =
        action === "note.edited"
          ? "edited a note"
          : action === "note.color_changed"
            ? "changed a note's color"
            : action === "note.moved"
              ? "moved a note"
              : "resized a note";
      const node = SlateNoteNodeSchema.parse({
        id: change.nodeId,
        slateId,
        type: "note",
        content: updated.content,
        position: placement.position,
        dimensions: updated.dimensions,
        color: updated.color ?? DEFAULT_NOTE_COLOR,
        votes: updated.votes,
        version: placement.version,
        updatedAt: updated.updatedAt.toISOString(),
      });

      return {
        node,
        action,
        summary,
        before: {
          content: current.content,
          position: currentPlacement.position,
          color: current.color ?? DEFAULT_NOTE_COLOR,
          dimensions: current.dimensions,
        },
        after: {
          content: updated.content,
          position: placement.position,
          color: updated.color ?? DEFAULT_NOTE_COLOR,
          dimensions: updated.dimensions,
        },
      };
    });

    if (!result) throw new Error("Note update transaction completed without a result.");
    return result;
  } catch (error) {
    if (isUnsupportedMongoTransaction(error)) {
      throw new HttpError(
        503,
        "Atomic note changes require MongoDB to run as a replica set or sharded cluster.",
      );
    }
    throw error;
  } finally {
    await session.endSession();
  }
}

function isUnsupportedMongoTransaction(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === 20;
}

function edgeSnapshot(
  edge: {
    _id: Types.ObjectId;
  } & SlateEdgeDocument,
) {
  return {
    id: edge._id.toString(),
    slateId: edge.slateId.toString(),
    sourceNodeId: edge.sourceNodeId.toString(),
    targetNodeId: edge.targetNodeId.toString(),
    label: edge.label,
  };
}
