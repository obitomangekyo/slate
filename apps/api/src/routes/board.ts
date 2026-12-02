import { CanvasNodeSchema, DimensionsSchema, NodeToneSchema } from "@slate/shared";
import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { sendGeneralError, sendSuccess } from "#/lib/httpErrors";
import { requireAuth, requireSlateAccess } from "#/middleware/auth";
import { validateRequest } from "#/middleware/validateRequest";
import { BoardActivityModel } from "#/models/boardActivity";
import { CanvasEdgeModel } from "#/models/edge";
import { CanvasNodeModel } from "#/models/node";
import { SlateModel } from "#/models/slate";
import { publishBoardChanged } from "#/services/boardRealtime";

export const boardRouter: Router = Router();
const Params = z.object({ slateId: z.string().refine(Types.ObjectId.isValid) });
const ActivityQuery = z.object({
  cursor: z.string().refine(Types.ObjectId.isValid).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});
const Change = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create"),
    node: CanvasNodeSchema.omit({ version: true, updatedAt: true }).extend({
      id: z.string().refine(Types.ObjectId.isValid),
    }),
  }),
  z.object({
    kind: z.literal("update"),
    nodeId: z.string().refine(Types.ObjectId.isValid),
    version: z.number().int().nonnegative(),
    changes: z
      .object({
        content: z.string().optional(),
        tone: NodeToneSchema.optional(),
        position: z.object({ x: z.number(), y: z.number() }).optional(),
        dimensions: DimensionsSchema.optional(),
      })
      .refine((value) => Object.keys(value).length > 0),
  }),
  z.object({
    kind: z.literal("delete"),
    nodeId: z.string().refine(Types.ObjectId.isValid),
    version: z.number().int().nonnegative(),
  }),
]);
boardRouter.use(requireAuth);

boardRouter.get(
  "/:slateId/activity",
  validateRequest(
    z.object({ params: Params, query: ActivityQuery }),
    (req) => ({ params: req.params, query: req.query }),
    async (_req, res, { params, query }) => {
      const slateId = params.slateId;
      const cursor = query.cursor
        ? await BoardActivityModel.findOne({ _id: query.cursor, slateId })
            .select("createdAt")
            .lean()
        : null;
      if (query.cursor && !cursor) return sendGeneralError(res, 400, "Invalid activity cursor.");
      const filter = cursor
        ? {
            slateId,
            $or: [
              { createdAt: { $lt: cursor.createdAt } },
              { createdAt: cursor.createdAt, _id: { $lt: cursor._id } },
            ],
          }
        : { slateId };
      const rows = await BoardActivityModel.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .limit(query.limit + 1)
        .lean();
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      sendSuccess(res, 200, "Board activity retrieved.", {
        activities: page.map((row) => ({
          id: row._id.toString(),
          actorId: row.actorId,
          actorName: row.actorName,
          action: row.action,
          nodeId: row.nodeId,
          summary: row.summary,
          before: row.before,
          after: row.after,
          nodeVersion: row.nodeVersion,
          undoneAt: row.undoneAt?.toISOString() ?? null,
          historyAction: row.historyAction ?? null,
          targetActivityId: row.targetActivityId ?? null,
          redoAvailable: row.redoAvailable ?? false,
          createdAt: row.createdAt.toISOString(),
        })),
        nextCursor: hasMore ? page.at(-1)?._id.toString() : null,
      });
    },
    [requireSlateAccess("viewer")],
  ),
);

// Board writes and their activity records share one endpoint so the feed only shows saved changes.
boardRouter.post(
  "/:slateId/changes",
  validateRequest(
    z.object({ params: Params, body: Change }),
    (req) => ({ params: req.params, body: req.body }),
    async (req, res, { params, body }) => {
      const slateId = params.slateId;
      const actor = req.user;
      if (!actor) return sendGeneralError(res, 401, "Authentication required");
      const slate = await SlateModel.findById(slateId).select("ownerId collaborators").lean();
      if (!slate) return sendGeneralError(res, 404, "Board not found");
      if (
        slate.ownerId !== actor.id &&
        !slate.collaborators.some((entry) => entry.userId === actor.id && entry.role === "editor")
      ) {
        return sendGeneralError(res, 403, "Editor permissions required");
      }

      if (body.kind === "create") {
        if (body.node.slateId !== slateId)
          return sendGeneralError(res, 400, "Note belongs to another board");
        const created = await CanvasNodeModel.create({
          _id: new Types.ObjectId(body.node.id),
          slateId,
          type: "note",
          content: body.node.content,
          position: body.node.position,
          dimensions: body.node.dimensions,
          tone: body.node.tone,
          votes: [],
          version: 0,
          updatedBy: actor.id,
        });
        const node = {
          id: created._id.toString(),
          slateId,
          type: created.type,
          content: created.content,
          position: created.position,
          dimensions: created.dimensions,
          tone: created.tone,
          votes: created.votes,
          version: created.version,
          updatedAt: created.updatedAt.toISOString(),
        };
        await clearRedoHistory(slateId);
        await BoardActivityModel.create({
          slateId,
          actorId: actor.id,
          actorName: actor.name,
          action: "note.created",
          nodeId: node.id,
          summary: "created a note",
          before: null,
          after: node,
          nodeVersion: 0,
        });
        await publishBoardChanged(params.slateId);
        return sendSuccess(res, 201, "Note created.", { node });
      }

      if (body.kind === "update") {
        const before = await CanvasNodeModel.findOne({
          _id: body.nodeId,
          slateId,
          version: body.version,
        }).lean();
        if (!before)
          return sendGeneralError(
            res,
            409,
            "This note changed elsewhere. Refresh the board and try again.",
          );
        const changed = await CanvasNodeModel.findOneAndUpdate(
          { _id: body.nodeId, slateId, version: body.version },
          { $set: { ...body.changes, updatedBy: actor.id }, $inc: { version: 1 } },
          { new: true },
        ).lean();
        if (!changed)
          return sendGeneralError(
            res,
            409,
            "This note changed elsewhere. Refresh the board and try again.",
          );
        const action =
          body.changes.content !== undefined
            ? "note.edited"
            : body.changes.tone !== undefined
              ? "note.tone_changed"
              : body.changes.position !== undefined
                ? "note.moved"
                : "note.resized";
        const summary =
          action === "note.edited"
            ? "edited a note"
            : action === "note.tone_changed"
              ? "changed a note's tone"
              : action === "note.moved"
                ? "moved a note"
                : "resized a note";
        const beforeSnapshot = {
          content: before.content,
          position: before.position,
          tone: before.tone,
          dimensions: before.dimensions,
        };
        const afterSnapshot = {
          content: changed.content,
          position: changed.position,
          tone: changed.tone,
          dimensions: changed.dimensions,
        };
        await clearRedoHistory(slateId);
        await BoardActivityModel.create({
          slateId,
          actorId: actor.id,
          actorName: actor.name,
          action,
          nodeId: body.nodeId,
          summary,
          before: beforeSnapshot,
          after: afterSnapshot,
          nodeVersion: changed.version,
        });
        await publishBoardChanged(slateId);
        return sendSuccess(res, 200, "Note saved.", {
          version: changed.version,
          updatedAt: changed.updatedAt.toISOString(),
        });
      }

      const deleted = await CanvasNodeModel.findOneAndDelete({
        _id: body.nodeId,
        slateId,
        version: body.version,
      }).lean();
      if (!deleted)
        return sendGeneralError(
          res,
          409,
          "This note changed elsewhere. Refresh the board and try again.",
        );
      await CanvasEdgeModel.deleteMany({
        slateId,
        $or: [{ sourceNodeId: body.nodeId }, { targetNodeId: body.nodeId }],
      });
      const snapshot = {
        id: deleted._id.toString(),
        slateId,
        type: deleted.type,
        content: deleted.content,
        position: deleted.position,
        dimensions: deleted.dimensions,
        tone: deleted.tone,
        votes: deleted.votes,
        version: deleted.version,
        updatedAt: deleted.updatedAt.toISOString(),
      };
      await clearRedoHistory(slateId);
      await BoardActivityModel.create({
        slateId,
        actorId: actor.id,
        actorName: actor.name,
        action: "note.deleted",
        nodeId: body.nodeId,
        summary: "deleted a note",
        before: snapshot,
        after: null,
        nodeVersion: deleted.version,
      });
      await publishBoardChanged(slateId);
      return sendSuccess(res, 200, "Note deleted.", {});
    },
    [requireSlateAccess("editor")],
  ),
);

async function clearRedoHistory(slateId: string) {
  // A fresh edit branches history, so actions previously undone can no longer be replayed.
  await BoardActivityModel.updateMany(
    { slateId, historyAction: "undo", redoAvailable: true },
    { $set: { redoAvailable: false } },
  );
}
