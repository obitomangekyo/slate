import { SlateActivityModel } from "#/models/slateActivity";
import { SlateHistoryModel } from "#/models/slateHistory";

const SLATE_HISTORY_ACTIONS = new Set([
  "note.created",
  "note.moved",
  "note.deleted",
  "note.restored",
  "edge.created",
  "edge.updated",
  "edge.deleted",
]);

export async function recordSlateActivity(input: Record<string, unknown>) {
  const activity = await SlateActivityModel.create(input);
  if (SLATE_HISTORY_ACTIONS.has(String(activity.action))) {
    await SlateHistoryModel.create({
      _id: activity._id,
      slateId: activity.slateId,
      actorId: activity.actorId,
      actorName: activity.actorName,
      action: activity.action,
      nodeId: activity.nodeId,
      summary: activity.summary,
      before: activity.before,
      after: activity.after,
      ...(activity.nodeVersion !== null && { nodeVersion: activity.nodeVersion }),
    });
  }
  return activity;
}
