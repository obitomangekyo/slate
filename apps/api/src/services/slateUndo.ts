import { DEFAULT_NOTE_COLOR, SlateEdgeSchema, SlateNoteNodeSchema } from "@slate/shared";
import { HttpError } from "#/lib/httpErrors";
import { SlateEdgeModel } from "#/models/edge";
import { NodeModel } from "#/models/node";
import { NoteModel } from "#/models/note";
import { SlateActivityModel } from "#/models/slateActivity";
import { SlateHistoryModel } from "#/models/slateHistory";
import { SlatePlacementModel } from "#/models/slatePlacement";

export type SlateUndoResult =
  | {
      kind: "slate";
      node: ReturnType<typeof SlateNoteNodeSchema.parse>;
      message: string;
    }
  | { kind: "deleted"; nodeId: string; message: string }
  | {
      kind: "edge";
      edge: ReturnType<typeof SlateEdgeSchema.parse> | null;
      edgeId: string;
      message: string;
    };

export async function stepSlateHistory(
  slateId: string,
  direction: "undo" | "redo",
  actor: { id: string; name: string },
) {
  const activity = await SlateHistoryModel.findOne(
    direction === "undo"
      ? {
          slateId,
          historyAction: null,
          undoneAt: null,
          action: {
            $in: [
              "note.created",
              "note.deleted",
              "note.moved",
              "edge.created",
              "edge.updated",
              "edge.deleted",
            ],
          },
        }
      : { slateId, historyAction: "undo", redoAvailable: true },
  ).sort({ createdAt: -1, _id: -1 });
  if (!activity) return null;
  return undoSlateActivity(slateId, activity._id.toString(), actor);
}

export async function undoSlateActivity(
  slateId: string,
  activityId: string,
  actor: { id: string; name: string },
): Promise<SlateUndoResult> {
  const activity = await SlateHistoryModel.findOne({ _id: activityId, slateId });
  if (!activity || activity.undoneAt)
    throw new HttpError(409, "This slate history step is unavailable.");
  const isRedo = activity.historyAction === "undo";
  const target =
    isRedo && activity.targetActivityId
      ? await SlateHistoryModel.findOne({ _id: activity.targetActivityId, slateId })
      : activity;
  if (!target) throw new HttpError(409, "This slate history step is unavailable.");
  const undo = async (
    kind: "slate" | "deleted" | "edge",
    nodeId: string,
    before: unknown,
    after: unknown,
    edgeId?: string,
    edge?: ReturnType<typeof SlateEdgeSchema.parse> | null,
  ) => {
    const now = new Date();
    activity.undoneAt = now;
    activity.undoneBy = actor.id;
    activity.redoAvailable = false;
    await activity.save();
    if (isRedo) {
      target.undoneAt = null;
      target.undoneBy = null;
      await target.save();
    }
    await SlateHistoryModel.create({
      slateId,
      actorId: actor.id,
      actorName: actor.name,
      action: activity.action,
      nodeId,
      summary: `${isRedo ? "redid" : "undid"} ${target.summary}`,
      before,
      after,
      historyAction: isRedo ? "redo" : "undo",
      targetActivityId: target._id.toString(),
      redoAvailable: !isRedo,
    });
    await SlateActivityModel.create({
      slateId,
      actorId: actor.id,
      actorName: actor.name,
      action: activity.action,
      nodeId,
      summary: `${isRedo ? "redid" : "undid"} ${target.summary}`,
      before,
      after,
      nodeVersion: null,
    });
    if (kind === "edge")
      return {
        kind,
        edge: edge ?? null,
        edgeId: edgeId ?? "",
        message: isRedo ? "Slate change redone." : "Slate change undone.",
      };
    if (kind === "deleted")
      return { kind, nodeId, message: isRedo ? "Slate change redone." : "Slate change undone." };
    const slateNode = await NodeModel.findOne({ _id: nodeId, slateId, type: "note" }).lean();
    const note = slateNode ? await NoteModel.findOne({ nodeId }).lean() : null;
    const placement = await SlatePlacementModel.findOne({ nodeId, slateId }).lean();
    if (!slateNode || !note || !placement)
      throw new HttpError(409, "The note is no longer on this slate.");
    return {
      kind,
      node: SlateNoteNodeSchema.parse({
        id: nodeId,
        slateId,
        type: "note",
        content: note.content,
        position: placement.position ?? { x: 0, y: 0 },
        dimensions: note.dimensions,
        color: note.color ?? DEFAULT_NOTE_COLOR,
        votes: note.votes,
        version: placement.version,
        updatedAt: note.updatedAt.toISOString(),
      }),
      message: isRedo ? "Slate change redone." : "Slate change undone.",
    };
  };
  if (activity.action.startsWith("edge.")) {
    const desired = isRedo ? target.after : target.before;
    const current = isRedo ? target.before : target.after;
    const id = desired?.id ?? current?.id ?? "";
    const edgeId = desired?.id ?? current?.id;
    if (!edgeId) throw new HttpError(409, "This connection has no saved snapshot.");
    const persisted = await SlateEdgeModel.findOne({ _id: edgeId, slateId }).lean();
    const expectedExists = current !== null;
    if (
      expectedExists !== Boolean(persisted) ||
      (persisted &&
        current &&
        (persisted.sourceNodeId.toString() !== current.sourceNodeId ||
          persisted.targetNodeId.toString() !== current.targetNodeId ||
          (persisted.label ?? undefined) !== current.label))
    ) {
      throw new HttpError(409, "This connection changed again. Undo that change first.");
    }
    if (desired) {
      const endpointsExist = await SlatePlacementModel.countDocuments({
        slateId,
        nodeId: { $in: [desired.sourceNodeId, desired.targetNodeId] },
      });
      if (endpointsExist !== 2)
        throw new HttpError(409, "A connection endpoint is no longer on this slate.");
    }
    if (!desired) await SlateEdgeModel.deleteOne({ _id: edgeId, slateId });
    else
      await SlateEdgeModel.updateOne(
        { _id: edgeId, slateId },
        {
          $set: {
            sourceNodeId: desired.sourceNodeId,
            targetNodeId: desired.targetNodeId,
            label: desired.label,
          },
          $setOnInsert: { slateId },
        },
        { upsert: true, runValidators: true },
      );
    return undo("edge", activity.nodeId, current, desired, id, desired);
  }
  if (
    activity.action === "note.created" ||
    activity.action === "note.restored" ||
    activity.action === "note.deleted"
  ) {
    // Redo reads the original slate change; the undo record stores its inverse snapshots.
    const source = isRedo ? target : activity;
    const deletion = source.before;
    const snapshot = SlateNoteNodeSchema.safeParse(
      deletion?.node ?? (activity.action === "note.deleted" ? source.before : source.after),
    );
    if (!snapshot.success) throw new HttpError(409, "This placement has no restorable snapshot.");
    const placement = await SlatePlacementModel.findOne({
      slateId,
      nodeId: activity.nodeId,
    }).lean();
    const shouldExist = isRedo
      ? activity.action !== "note.deleted"
      : activity.action === "note.deleted";
    if (shouldExist) {
      if (
        !(await NodeModel.exists({ _id: activity.nodeId, slateId, type: "note" })) ||
        !(await NoteModel.exists({ nodeId: activity.nodeId }))
      )
        throw new HttpError(409, "The note no longer exists.");
      await SlatePlacementModel.updateOne(
        { slateId, nodeId: activity.nodeId },
        { $setOnInsert: { position: snapshot.data.position } },
        { upsert: true },
      );
      const edges = deletion?.edges ?? [];
      await Promise.all(
        edges.map((value: unknown) => {
          const parsed = SlateEdgeSchema.safeParse(value);
          return parsed.success
            ? SlateEdgeModel.updateOne(
                { _id: parsed.data.id, slateId },
                {
                  $setOnInsert: {
                    sourceNodeId: parsed.data.sourceNodeId,
                    targetNodeId: parsed.data.targetNodeId,
                    label: parsed.data.label,
                  },
                },
                { upsert: true },
              )
            : Promise.resolve();
        }),
      );
      return undo("slate", activity.nodeId, null, snapshot.data);
    }
    if (!placement) throw new HttpError(409, "This note placement has already been removed.");
    await SlatePlacementModel.deleteOne({ _id: placement._id });
    await SlateEdgeModel.deleteMany({
      slateId,
      $or: [{ sourceNodeId: activity.nodeId }, { targetNodeId: activity.nodeId }],
    });
    return undo("deleted", activity.nodeId, snapshot.data, null);
  }
  if (activity.action === "note.moved") {
    const before = activity.before;
    const after = activity.after;
    const desired = (isRedo ? after : before)?.position;
    const expected = (isRedo ? before : after)?.position;
    if (!desired || !expected) throw new HttpError(409, "This move has no position snapshot.");
    const placement = await SlatePlacementModel.findOne({
      slateId,
      nodeId: activity.nodeId,
    }).lean();
    const currentPosition = placement?.position ?? { x: 0, y: 0 };
    if (!placement || currentPosition.x !== expected.x || currentPosition.y !== expected.y)
      throw new HttpError(409, "The note moved again. Undo that move first.");
    await SlatePlacementModel.updateOne(
      { _id: placement._id, version: placement.version },
      { $set: { position: desired }, $inc: { version: 1 } },
    );
    return undo("slate", activity.nodeId, expected, desired);
  }
  throw new HttpError(409, "This activity is not a slate history step.");
}
