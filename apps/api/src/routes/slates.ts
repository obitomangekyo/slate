import { createHash, randomBytes } from "node:crypto";
import {
  DEFAULT_NOTE_COLOR,
  DEFAULT_NOTE_DIMENSIONS,
  InviteSlateCollaboratorsInputSchema,
  MAX_EDGE_LABEL_LENGTH,
  NoteDimensionsInputSchema,
  NoteSchema,
  SlateEdgeSchema,
  SlatePlacementSchema,
  UpdateSlateCollaboratorRoleSchema,
  UpdateSlateInputSchema,
} from "@slate/shared";
import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { env } from "#/env";
import { sendSlateInvitation } from "#/lib/email";
import { HttpError, sendGeneralError, sendSuccess } from "#/lib/httpErrors";
import { requireAuth, requireSlateAccess } from "#/middleware/auth";
import { validateRequest } from "#/middleware/validateRequest";
import { SlateEdgeModel } from "#/models/edge";
import { NodeModel } from "#/models/node";
import { NoteModel } from "#/models/note";
import { NoteRevisionModel } from "#/models/noteRevision";
import { SlateModel } from "#/models/slate";
import { SlateActivityModel } from "#/models/slateActivity";
import { SlateHistoryModel } from "#/models/slateHistory";
import { SlateInvitationModel } from "#/models/slateInvitation";
import { SlatePlacementModel } from "#/models/slatePlacement";
import { SlateStarModel } from "#/models/slateStar";
import { UserModel } from "#/models/user";
import { runAuditedAction } from "#/services/audit";
import { recordSlateActivity } from "#/services/recordSlateActivity";
import { applySlateMutationOnSlate } from "#/services/slateMutation";
import { readSlateRecords } from "#/services/slateRead";
import {
  publishNoteHistoryReset,
  publishSlateChanged,
  syncCollaboratorEditorAccess,
} from "#/services/slateRealtime";

export const slatesRouter: Router = Router();

// URL query values arrive as text; this schema checks them and converts limit to a number.
const SlateListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(12),
  starred: z.enum(["true", "false"]).optional(),
  scope: z.enum(["all", "owned", "shared"]).default("all"),
  search: z.string().trim().max(100).default(""),
  cursor: z.string().optional(),
});
const SlateIdParamsSchema = z.object({ slateId: z.string().min(1) });

// This read-only endpoint is intentionally outside the authenticated routes below.
slatesRouter.get("/public/:slateId", async (req, res) => {
  const slateId = req.params.slateId;
  if (typeof slateId !== "string" || !Types.ObjectId.isValid(slateId)) {
    sendGeneralError(res, 400, "Invalid slate ID");
    return;
  }
  const slate = await SlateModel.findById(slateId).lean();
  if (!slate) {
    sendGeneralError(res, 404, "Slate not found");
    return;
  }
  if (!(slate.isPublic ?? true)) {
    sendGeneralError(res, 403, "This slate is private");
    return;
  }
  const [records, edges] = await Promise.all([
    readSlateRecords(slateId, false),
    SlateEdgeModel.find({ slateId }).lean(),
  ]);
  sendSuccess(res, 200, "Public slate retrieved.", {
    slate: {
      id: slate._id.toString(),
      title: slate.title,
      isPublic: true,
      starred: false,
      updatedAt: slate.updatedAt.toISOString(),
      // Public viewers need the slate only; collaborator identities stay private.
      ownerId: "public-viewer",
      collaborators: [],
      ...records,
      edges: edges.map((e) => ({
        id: e._id.toString(),
        slateId: e.slateId.toString(),
        sourceNodeId: e.sourceNodeId.toString(),
        targetNodeId: e.targetNodeId.toString(),
        ...(e.label !== undefined && { label: e.label }),
      })),
    },
  });
});

// A private invite link reveals only the slate name; public links may preview its slate.
slatesRouter.get("/invitations/:token", async (req, res) => {
  const token = req.params.token;
  if (typeof token !== "string") {
    sendGeneralError(res, 400, "Invalid invitation");
    return;
  }
  const invitation = await SlateInvitationModel.findOne({
    tokenHash: createHash("sha256").update(token).digest("hex"),
    acceptedAt: null,
    deliveryFailed: false,
    expiresAt: { $gt: new Date() },
  }).lean();
  if (!invitation) {
    sendGeneralError(res, 404, "Invitation expired or already used");
    return;
  }
  const [slate, inviter] = await Promise.all([
    SlateModel.findById(invitation.slateId).select("title isPublic").lean(),
    UserModel.findById(invitation.invitedBy).select("name").lean(),
  ]);
  if (!slate) {
    sendGeneralError(res, 404, "Slate not found");
    return;
  }
  sendSuccess(res, 200, "Invitation retrieved.", {
    invitation: {
      slateId: slate._id.toString(),
      slateTitle: slate.title,
      isPublic: slate.isPublic ?? true,
      role: invitation.role,
      invitedBy: inviter?.name ?? "A Slate collaborator",
    },
  });
});

slatesRouter.use(requireAuth);

slatesRouter.post(
  "/:slateId/invitations",
  requireSlateAccess("editor"),
  validateRequest(
    z.object({ params: SlateIdParamsSchema, body: InviteSlateCollaboratorsInputSchema }),
    (req) => ({ params: req.params, body: req.body }),
    async (req, res, { params, body }) => {
      const slate = await SlateModel.findById(params.slateId).lean();
      if (!slate) {
        sendGeneralError(res, 404, "Slate not found");
        return;
      }
      const currentUserId = req.user?.id;
      if (!currentUserId) {
        sendGeneralError(res, 401, "Authentication required");
        return;
      }
      if (slate.ownerId !== currentUserId && body.some(({ role }) => role === "editor")) {
        await runAuditedAction(
          req,
          {
            action: "slate.access_denied",
            actorId: currentUserId,
            resourceType: "slate",
            resourceId: params.slateId,
            details: { reason: "only_owner_can_invite_editors" },
          },
          async () => {
            throw new HttpError(403, "Only the slate owner can invite editors");
          },
        );
        return;
      }
      const distinctEmails = [...new Set(body.map((item) => item.email))];
      const results = await runAuditedAction(
        req,
        {
          action: "slate.invitations_sent",
          actorId: currentUserId,
          resourceType: "slate",
          resourceId: params.slateId,
          details: {
            requestedCount: body.length,
            roles: body.map(({ role }) => role),
          },
        },
        () =>
          Promise.all(
            body.map(async ({ email, role }) => {
              if (email === req.user?.email.toLowerCase())
                return { email, role, sent: false, reason: "You cannot invite your own account" };
              if (distinctEmails.filter((candidate) => candidate === email).length > 1)
                return { email, role, sent: false, reason: "This address appears more than once" };
              const existingUser = await UserModel.findOne({ email }).select("_id").lean();
              if (
                existingUser &&
                (slate.ownerId === existingUser._id.toString() ||
                  slate.collaborators.some(
                    (person) => person.userId === existingUser._id.toString(),
                  ))
              ) {
                return { email, role, sent: false, reason: "This person already has access" };
              }
              const token = randomBytes(32).toString("base64url");
              const tokenHash = createHash("sha256").update(token).digest("hex");
              const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1_000);
              try {
                // Replace an older pending invite so only the newest emailed link can be used.
                await SlateInvitationModel.findOneAndUpdate(
                  { slateId: params.slateId, email },
                  {
                    $set: {
                      tokenHash,
                      expiresAt,
                      invitedBy: currentUserId,
                      role,
                      acceptedAt: null,
                      deliveryFailed: false,
                    },
                  },
                  { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
                );
                await sendSlateInvitation(
                  email,
                  slate.title,
                  `${env.WEB_APP_URL}/invitations/${token}`,
                );
                return { email, role, sent: true };
              } catch {
                await SlateInvitationModel.updateOne(
                  { slateId: params.slateId, email, tokenHash },
                  { $set: { deliveryFailed: true } },
                );
                return {
                  email,
                  role,
                  sent: false,
                  reason: "The invitation email could not be sent",
                };
              }
            }),
          ),
        (sentResults) => {
          const sentCount = sentResults.filter((item) => item.sent).length;
          return {
            outcome: sentCount === sentResults.length ? "succeeded" : "partial",
            details: { sentCount, failedCount: sentResults.length - sentCount },
          };
        },
      );
      sendSuccess(res, 200, "Invitations processed.", { results });
    },
  ),
);

slatesRouter.post(
  "/invitations/:token/accept",
  validateRequest(
    z.object({ params: z.object({ token: z.string().min(20) }) }),
    (req) => ({ params: req.params }),
    async (req, res, { params }) => {
      const hash = createHash("sha256").update(params.token).digest("hex");
      const invitation = await SlateInvitationModel.findOne({
        tokenHash: hash,
        acceptedAt: null,
        deliveryFailed: false,
        expiresAt: { $gt: new Date() },
      });
      if (!invitation) {
        await runAuditedAction(
          req,
          {
            action: "slate.access_denied",
            actorId: req.user?.id ?? null,
            resourceType: "slate",
            details: { reason: "invitation_invalid_or_expired" },
          },
          async () => {
            throw new HttpError(404, "Invitation expired or already used");
          },
        );
        return;
      }
      if (invitation.email !== req.user?.email.toLowerCase()) {
        await runAuditedAction(
          req,
          {
            action: "slate.access_denied",
            actorId: req.user?.id ?? null,
            resourceType: "slate",
            resourceId: invitation.slateId.toString(),
            details: { reason: "invitation_email_mismatch" },
          },
          async () => {
            throw new HttpError(403, "Sign in with the invited email address");
          },
        );
        return;
      }
      const acceptingUserId = req.user?.id;
      if (!acceptingUserId) {
        sendGeneralError(res, 401, "Authentication required");
        return;
      }
      const slate = await SlateModel.findById(invitation.slateId).select("ownerId collaborators");
      if (!slate) {
        sendGeneralError(res, 404, "Slate not found");
        return;
      }
      const slateId = invitation.slateId.toString();
      const previousRole =
        slate.ownerId === acceptingUserId
          ? "owner"
          : (slate.collaborators.find((person) => person.userId === acceptingUserId)?.role ?? null);
      await runAuditedAction(
        req,
        {
          action: "slate.invitation_accepted",
          actorId: acceptingUserId,
          resourceType: "slate",
          resourceId: slateId,
          before: { collaboratorRole: previousRole },
          details: { invitedRole: invitation.role },
        },
        async () => {
          if (
            slate.ownerId !== acceptingUserId &&
            !slate.collaborators.some((person) => person.userId === acceptingUserId)
          ) {
            // The conditional update makes repeated or simultaneous clicks add at most one membership.
            await SlateModel.updateOne(
              {
                _id: slate._id,
                ownerId: { $ne: acceptingUserId },
                "collaborators.userId": { $ne: acceptingUserId },
              },
              { $push: { collaborators: { userId: acceptingUserId, role: invitation.role } } },
            );
          }
          const accepted = await SlateInvitationModel.findOneAndUpdate(
            {
              _id: invitation._id,
              acceptedAt: null,
              expiresAt: { $gt: new Date() },
              deliveryFailed: false,
            },
            { $set: { acceptedAt: new Date() } },
          );
          if (!accepted) throw new HttpError(409, "This invitation was already accepted");
        },
        () => ({ after: { collaboratorRole: invitation.role, invitationAccepted: true } }),
      );
      await publishSlateChanged(slateId);
      sendSuccess(res, 200, "Invitation accepted.", {
        slateId: invitation.slateId.toString(),
      });
    },
  ),
);

slatesRouter.get(
  "/",
  validateRequest(
    z.object({ query: SlateListQuerySchema }),
    (req) => ({ query: req.query }),
    async (req, res, { query }) => {
      const userId = req.user?.id;
      if (!userId) {
        sendGeneralError(res, 401, "Authentication required");
        return;
      }

      // Middleware already checked this query and converted the limit into a number.
      const {
        limit: limitValue,
        starred: starredFilter,
        cursor: cursorValue,
        scope,
        search,
      } = query;
      // `?starred=true` or `?starred=false` lets the page ask for one shelf at a time.
      // Leaving it out keeps the endpoint useful for callers that really want every slate.
      let cursor: { updatedAt: string; objectId: Types.ObjectId; filter: string } | undefined;
      if (cursorValue !== undefined) {
        try {
          // The browser sends a bookmark for the last slate it saw, so the next page can continue after it.
          const parsed = JSON.parse(Buffer.from(cursorValue, "base64url").toString("utf8"));
          if (
            !parsed ||
            typeof parsed.updatedAt !== "string" ||
            typeof parsed.id !== "string" ||
            typeof parsed.filter !== "string" ||
            !Types.ObjectId.isValid(parsed.id)
          )
            throw new Error();
          if (!Number.isFinite(Date.parse(parsed.updatedAt))) throw new Error();
          const filterKey = JSON.stringify([scope, search, starredFilter ?? "any"]);
          // A page bookmark only makes sense for the same search and filters.
          if (parsed.filter !== filterKey) throw new Error();
          cursor = {
            updatedAt: parsed.updatedAt,
            objectId: new Types.ObjectId(parsed.id),
            filter: parsed.filter,
          };
        } catch {
          sendGeneralError(res, 400, "Invalid slate cursor");
          return;
        }
      }
      // Stars are saved per user, so fetch this user's starred slate IDs separately.
      const starredIds = await SlateStarModel.distinct("slateId", { userId });
      // Start with slates this person owns or has been invited to join.
      const clauses: Record<string, unknown>[] = [
        scope === "owned"
          ? { ownerId: userId }
          : scope === "shared"
            ? { "collaborators.userId": userId }
            : { $or: [{ ownerId: userId }, { "collaborators.userId": userId }] },
      ];
      // `$in` means "the slate ID is in my starred IDs"; `$nin` means "it is not in that list".
      if (starredFilter === "true") clauses.push({ _id: { $in: starredIds } });
      if (starredFilter === "false") clauses.push({ _id: { $nin: starredIds } });
      if (search) {
        // Match a name against slates, people listed on them, and their shareable URL ID.
        const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const namePattern = new RegExp(escapedSearch, "i");
        const matchingUsers = await UserModel.find({ name: namePattern }).select("_id").lean();
        const matchingUserIds = matchingUsers.map((user) => user._id.toString());
        clauses.push({
          $or: [
            { title: namePattern },
            ...(matchingUserIds.length
              ? [
                  { ownerId: { $in: matchingUserIds } },
                  { "collaborators.userId": { $in: matchingUserIds } },
                ]
              : []),
            {
              $expr: {
                $regexMatch: { input: { $toString: "$_id" }, regex: escapedSearch, options: "i" },
              },
            },
          ],
        });
      }
      if (cursor) {
        clauses.push({
          $or: [
            { updatedAt: { $lt: new Date(cursor.updatedAt) } },
            { updatedAt: new Date(cursor.updatedAt), _id: { $lt: cursor.objectId } },
          ],
        });
      }
      const filter = { $and: clauses };
      // Put the newest changes first and use the ID to keep page boundaries steady.
      const rows = await SlateModel.aggregate([
        // 1. Keep only documents matching the rules above.
        { $match: filter },
        // 2. Add a temporary `starred` value by checking whether this slate's ID is in starredIds.
        { $addFields: { starred: { $in: ["$_id", starredIds] } } },
        // Recent activity leads the list; ID breaks ties when two edits share a timestamp.
        { $sort: { updatedAt: -1, _id: -1 } },
        // Take one extra row so the browser can tell whether to offer another page.
        { $limit: limitValue + 1 },
      ]);
      const hasMore = rows.length > limitValue;
      const slates = rows.slice(0, limitValue);

      const slateIds = slates.map((s) => s._id);
      // `aggregate` is MongoDB's pipeline tool: match notes on this page, count them,
      // and keep a small selection of recent notes for the card preview.
      const [placements, slateNodes, activityStats] = await Promise.all([
        SlatePlacementModel.find({ slateId: { $in: slateIds } }).lean(),
        NodeModel.find({ slateId: { $in: slateIds }, type: "note" }).lean(),
        SlateActivityModel.aggregate([
          { $match: { slateId: { $in: slateIds } } },
          { $group: { _id: "$slateId", latestActivityAt: { $max: "$createdAt" } } },
        ]),
      ]);
      const noteIds = slateNodes
        .filter((node) => placements.some((placement) => placement.nodeId.equals(node._id)))
        .map((node) => node._id);
      const notes = await NoteModel.find({ nodeId: { $in: noteIds } }).lean();
      const noteMap = new Map(notes.map((note) => [note.nodeId.toString(), note]));
      const statsMap = new Map<
        string,
        {
          count: number;
          previewNodes: Array<{
            id: string;
            content: string;
            position: { x: number; y: number };
            dimensions: { width: number; height: number };
            color: string;
          }>;
          latestNodeUpdatedAt: Date;
        }
      >();
      for (const placement of placements) {
        const note = noteMap.get(placement.nodeId.toString());
        if (!note) continue;
        const slateKey = placement.slateId.toString();
        const stats = statsMap.get(slateKey) ?? {
          count: 0,
          previewNodes: [],
          latestNodeUpdatedAt: note.updatedAt,
        };
        stats.count += 1;
        if (stats.previewNodes.length < 7)
          stats.previewNodes.push({
            id: note.nodeId.toString(),
            content: note.content,
            position: placement.position ?? { x: 0, y: 0 },
            dimensions: note.dimensions ?? { width: 260, height: 180 },
            color: note.color ?? DEFAULT_NOTE_COLOR,
          });
        if (note.updatedAt > stats.latestNodeUpdatedAt) stats.latestNodeUpdatedAt = note.updatedAt;
        statsMap.set(slateKey, stats);
      }
      const activityMap = new Map(
        activityStats.map((stats) => [stats._id.toString(), stats.latestActivityAt]),
      );

      const payload = slates.map((slate) => ({
        id: slate._id.toString(),
        title: slate.title,
        isPublic: slate.isPublic ?? true,
        starred: slate.starred,
        createdAt: slate.createdAt.toISOString(),
        nodeCount: statsMap.get(slate._id.toString())?.count ?? 0,
        updatedAt: new Date(
          Math.max(
            slate.updatedAt.getTime(),
            statsMap.get(slate._id.toString())?.latestNodeUpdatedAt?.getTime() ?? 0,
            activityMap.get(slate._id.toString())?.getTime() ?? 0,
          ),
        ).toISOString(),
        previewNodes: statsMap.get(slate._id.toString())?.previewNodes ?? [],
      }));

      // The cursor is just a bookmark for the final slate in this page. Base64 makes
      // it convenient to pass as a URL value; it is not encryption or a secret.
      const last = slates.at(-1);
      sendSuccess(res, 200, "Slates retrieved.", {
        slates: payload,
        nextCursor:
          hasMore && last
            ? Buffer.from(
                JSON.stringify({
                  updatedAt: last.updatedAt.toISOString(),
                  id: last._id.toString(),
                  filter: JSON.stringify([scope, search, starredFilter ?? "any"]),
                }),
              ).toString("base64url")
            : null,
      });
    },
  ),
);

slatesRouter.post("/", async (req, res) => {
  const userId = req.user?.id;
  if (!userId) {
    sendGeneralError(res, 401, "Authentication required");
    return;
  }

  const created = await runAuditedAction(
    req,
    { action: "slate.created", actorId: userId, resourceType: "slate" },
    () =>
      SlateModel.create({
        ownerId: userId,
      }),
    (slate) => ({
      resourceId: slate._id.toString(),
      statusCode: 201,
      after: { title: slate.title, isPublic: slate.isPublic },
    }),
  );

  sendSuccess(res, 201, "Slate created.", {
    slate: {
      id: created._id.toString(),
      title: created.title,
      isPublic: created.isPublic,
      starred: false,
      createdAt: created.createdAt.toISOString(),
      nodeCount: 0,
      updatedAt: created.updatedAt.toISOString(),
      previewNodes: [],
    },
  });
});

slatesRouter.get(
  "/:slateId",
  validateRequest(
    z.object({ params: SlateIdParamsSchema }),
    (req) => ({ params: req.params }),
    async (req, res, { params }) => {
      const slateId = params.slateId;
      const userId = req.user?.id;
      if (!userId) {
        sendGeneralError(res, 401, "Authentication required");
        return;
      }

      const slate = await SlateModel.findById(slateId).lean();

      if (!slate) {
        await runAuditedAction(
          req,
          {
            action: "slate.access_denied",
            actorId: userId,
            resourceType: "slate",
            resourceId: slateId,
            details: { reason: "slate_not_found" },
          },
          async () => {
            throw new HttpError(404, "Slate not found");
          },
        );
        return;
      }

      // Public slates are readable by anyone; private slates require a saved collaborator role.
      if (
        !(slate.isPublic ?? true) &&
        slate.ownerId !== userId &&
        !slate.collaborators.some((collaborator) => collaborator.userId === userId)
      ) {
        await runAuditedAction(
          req,
          {
            action: "slate.access_denied",
            actorId: userId,
            resourceType: "slate",
            resourceId: slateId,
            details: { reason: "private_slate_not_shared" },
          },
          async () => {
            throw new HttpError(403, "Access denied");
          },
        );
        return;
      }

      // Check access before loading nodes and edges so private slate data is never read for a denial.
      const [records, edges, star, users] = await Promise.all([
        readSlateRecords(slateId),
        SlateEdgeModel.find({ slateId }).lean(),
        // This lookup is personal; it doesn't read or change shared slate data.
        SlateStarModel.exists({ slateId, userId }),
        UserModel.find({ _id: { $in: slate.collaborators.map((person) => person.userId) } })
          .select("name")
          .lean(),
      ]);
      const collaboratorNames = new Map(users.map((user) => [user._id.toString(), user.name]));

      sendSuccess(res, 200, "Slate retrieved.", {
        slate: {
          id: slate._id.toString(),
          title: slate.title,
          ownerId: slate.ownerId,
          isPublic: slate.isPublic ?? true,
          collaborators: slate.collaborators.map((c) => ({
            userId: c.userId,
            name: collaboratorNames.get(c.userId),
            role: c.role,
          })),
          starred: Boolean(star),
          updatedAt: slate.updatedAt.toISOString(),
          ...records,
          edges: edges.map((e) => ({
            id: e._id.toString(),
            slateId: e.slateId.toString(),
            sourceNodeId: e.sourceNodeId.toString(),
            targetNodeId: e.targetNodeId.toString(),
            ...(e.label !== undefined && { label: e.label }),
          })),
        },
      });
    },
  ),
);

slatesRouter.patch(
  "/:slateId/collaborators/:userId",
  validateRequest(
    z.object({
      params: z.object({ slateId: z.string().min(1), userId: z.string().min(1) }),
      body: UpdateSlateCollaboratorRoleSchema,
    }),
    (req) => ({ params: req.params, body: req.body }),
    async (req, res, { params, body }) => {
      const actorId = req.user?.id;
      if (!actorId) {
        sendGeneralError(res, 401, "Authentication required");
        return;
      }
      const slate = await SlateModel.findById(params.slateId)
        .select("ownerId collaborators")
        .lean();
      if (!slate) {
        sendGeneralError(res, 404, "Slate not found");
        return;
      }
      if (slate.ownerId !== actorId) {
        await runAuditedAction(
          req,
          {
            action: "slate.access_denied",
            actorId,
            resourceType: "slate",
            resourceId: params.slateId,
            details: { reason: "only_owner_can_change_collaborator_role" },
          },
          async () => {
            throw new HttpError(403, "Only the slate owner can change collaborator roles");
          },
        );
        return;
      }
      const collaborator = slate.collaborators.find((person) => person.userId === params.userId);
      if (!collaborator) {
        sendGeneralError(res, 404, "Collaborator not found");
        return;
      }
      await runAuditedAction(
        req,
        {
          action: "slate.collaborator_role_updated",
          actorId,
          resourceType: "slate",
          resourceId: params.slateId,
          before: { collaboratorRole: collaborator.role },
          details: { collaboratorId: params.userId },
        },
        async () => {
          const updatedSlate = await SlateModel.findOneAndUpdate(
            { _id: params.slateId, "collaborators.userId": params.userId },
            { $set: { "collaborators.$.role": body.role } },
            { returnDocument: "after" },
          )
            .select("collaborators")
            .lean();
          const updated = updatedSlate?.collaborators.find(
            (person) => person.userId === params.userId,
          );
          if (!updated) throw new HttpError(404, "Collaborator not found");
          return updated.role;
        },
        (role) => ({ after: { collaboratorRole: role } }),
      );
      await syncCollaboratorEditorAccess(params.slateId, params.userId, body.role);
      await publishSlateChanged(params.slateId);
      sendSuccess(res, 200, "Collaborator role updated.", {
        userId: params.userId,
        role: body.role,
      });
    },
    [requireSlateAccess("editor")],
  ),
);

slatesRouter.post(
  "/:slateId/star",
  validateRequest(
    z.object({ params: SlateIdParamsSchema }),
    (req) => ({ params: req.params }),
    async (req, res, { params }) => {
      const userId = req.user?.id;
      if (!userId) {
        sendGeneralError(res, 401, "Authentication required");
        return;
      }

      const wasStarred = Boolean(await SlateStarModel.exists({ slateId: params.slateId, userId }));
      await runAuditedAction(
        req,
        {
          action: "slate.starred",
          actorId: userId,
          resourceType: "slate",
          resourceId: params.slateId,
          before: { starred: wasStarred },
        },
        async () => {
          // Save only this user's star, without changing the shared slate's updatedAt.
          await SlateStarModel.updateOne(
            { slateId: params.slateId, userId },
            { $setOnInsert: { slateId: params.slateId, userId } },
            { upsert: true },
          );
        },
        () => ({ after: { starred: true }, details: { changed: !wasStarred } }),
      );
      sendSuccess(res, 200, "Slate starred.", { starred: true });
    },
    [requireSlateAccess("viewer")],
  ),
);

slatesRouter.delete(
  "/:slateId/star",
  validateRequest(
    z.object({ params: SlateIdParamsSchema }),
    (req) => ({ params: req.params }),
    async (req, res, { params }) => {
      const userId = req.user?.id;
      if (!userId) {
        sendGeneralError(res, 401, "Authentication required");
        return;
      }

      const wasStarred = Boolean(await SlateStarModel.exists({ slateId: params.slateId, userId }));
      await runAuditedAction(
        req,
        {
          action: "slate.unstarred",
          actorId: userId,
          resourceType: "slate",
          resourceId: params.slateId,
          before: { starred: wasStarred },
        },
        async () => {
          // Remove only this user's star; collaborators' stars are left alone.
          await SlateStarModel.deleteOne({ slateId: params.slateId, userId });
        },
        () => ({ after: { starred: false }, details: { changed: wasStarred } }),
      );
      sendSuccess(res, 200, "Slate unstarred.", { starred: false });
    },
    [requireSlateAccess("viewer")],
  ),
);

slatesRouter.patch(
  "/:slateId",
  validateRequest(
    z.object({ params: SlateIdParamsSchema, body: UpdateSlateInputSchema }),
    (req) => ({ params: req.params, body: req.body }),
    async (req, res, { params, body }) => {
      const userId = req.user?.id;
      if (!userId) {
        sendGeneralError(res, 401, "Authentication required");
        return;
      }

      const current = await SlateModel.findById(params.slateId)
        .select("ownerId title isPublic")
        .lean();
      if (!current) {
        sendGeneralError(res, 404, "Slate not found");
        return;
      }
      // Editors may rename a slate, but only its owner controls whether the link is public.
      if (body.isPublic !== undefined && current.ownerId !== userId) {
        await runAuditedAction(
          req,
          {
            action: "slate.access_denied",
            actorId: userId,
            resourceType: "slate",
            resourceId: params.slateId,
            details: { reason: "only_owner_can_change_visibility" },
          },
          async () => {
            throw new HttpError(403, "Only the slate owner can change visibility");
          },
        );
        return;
      }
      const slateUpdate = await runAuditedAction(
        req,
        {
          action: "slate.updated",
          actorId: userId,
          resourceType: "slate",
          resourceId: params.slateId,
          before: { title: current.title, isPublic: current.isPublic ?? true },
          details: { changedFields: Object.keys(body) },
        },
        async () => {
          const updatedSlate = await SlateModel.findByIdAndUpdate(
            params.slateId,
            { $set: body },
            { returnDocument: "after" },
          ).lean();
          if (!updatedSlate) throw new HttpError(404, "Slate not found");

          // Include the current user's star state in the response without changing shared slate data.
          const starredByUser = await SlateStarModel.exists({ slateId: updatedSlate._id, userId });
          return { updatedSlate, starredByUser };
        },
        ({ updatedSlate }) => ({
          after: { title: updatedSlate.title, isPublic: updatedSlate.isPublic ?? true },
        }),
      );

      sendSuccess(res, 200, "Slate updated.", {
        slate: {
          id: slateUpdate.updatedSlate._id.toString(),
          title: slateUpdate.updatedSlate.title,
          isPublic: slateUpdate.updatedSlate.isPublic ?? true,
          starred: Boolean(slateUpdate.starredByUser),
          updatedAt: slateUpdate.updatedSlate.updatedAt.toISOString(),
        },
      });
    },
    [requireSlateAccess("editor")],
  ),
);

slatesRouter.delete(
  "/:slateId",
  validateRequest(
    z.object({ params: SlateIdParamsSchema }),
    (req) => ({ params: req.params }),
    async (req, res, { params }) => {
      const userId = req.user?.id;
      const slateId = params.slateId;

      const slate = await SlateModel.findById(slateId).lean();
      if (!slate) {
        sendGeneralError(res, 404, "Slate not found");
        return;
      }

      if (slate.ownerId !== userId) {
        await runAuditedAction(
          req,
          {
            action: "slate.access_denied",
            actorId: userId ?? null,
            resourceType: "slate",
            resourceId: slateId,
            details: { reason: "only_owner_can_delete" },
          },
          async () => {
            throw new HttpError(403, "Only the slate owner can delete this slate");
          },
        );
        return;
      }

      await runAuditedAction(
        req,
        {
          action: "slate.deleted",
          actorId: userId,
          resourceType: "slate",
          resourceId: slateId,
          before: { title: slate.title, isPublic: slate.isPublic ?? true },
        },
        async () => {
          const slateNodes = await NodeModel.find({ slateId }).select("_id").lean();
          await Promise.all([
            SlateModel.findByIdAndDelete(slateId),
            // Remove personal stars too, so no orphaned star records remain.
            SlateStarModel.deleteMany({ slateId }),
            SlatePlacementModel.deleteMany({ slateId }),
            NoteModel.deleteMany({ nodeId: { $in: slateNodes.map((node) => node._id) } }),
            NodeModel.deleteMany({ slateId }),
            NoteRevisionModel.deleteMany({ slateId }),
            SlateActivityModel.deleteMany({ slateId }),
            SlateHistoryModel.deleteMany({ slateId }),
            SlateEdgeModel.deleteMany({ slateId }),
          ]);
        },
        () => ({ statusCode: 204, after: { deleted: true } }),
      );

      res.status(204).end();
    },
    [requireSlateAccess("editor")],
  ),
);

const Params = z.object({ slateId: z.string().refine(Types.ObjectId.isValid) });
const CursorPageQuery = z.object({
  cursor: z.string().refine(Types.ObjectId.isValid).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});
const Change = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create"),
    mutationId: z.string().min(1),
    note: NoteSchema.omit({
      votes: true,
      collaborationGeneration: true,
      version: true,
      updatedAt: true,
    }).extend({
      nodeId: z.string().refine(Types.ObjectId.isValid),
      dimensions: NoteDimensionsInputSchema,
    }),
    placement: SlatePlacementSchema.omit({ id: true, version: true, updatedAt: true }),
  }),
  z
    .object({
      kind: z.literal("update"),
      mutationId: z.string().min(1),
      nodeId: z.string().refine(Types.ObjectId.isValid),
      version: z.number().int().nonnegative(),
      noteChanges: z.object({
        content: z.string().optional(),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .nullable()
          .optional(),
        dimensions: NoteDimensionsInputSchema.optional(),
      }),
      placementChanges: z
        .object({ position: z.object({ x: z.number(), y: z.number() }) })
        .optional(),
    })
    .refine(
      (value) => Object.keys(value.noteChanges).length > 0 || value.placementChanges !== undefined,
    ),
  z.object({
    kind: z.literal("delete"),
    mutationId: z.string().min(1),
    nodeId: z.string().refine(Types.ObjectId.isValid),
    version: z.number().int().nonnegative(),
  }),
]);
const EdgeChange = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create"),
    mutationId: z.string().min(1).optional(),
    edge: SlateEdgeSchema.extend({
      id: z.string().refine(Types.ObjectId.isValid),
      slateId: z.string().refine(Types.ObjectId.isValid),
      sourceNodeId: z.string().refine(Types.ObjectId.isValid),
      targetNodeId: z.string().refine(Types.ObjectId.isValid),
    }),
  }),
  z.object({
    kind: z.literal("update"),
    mutationId: z.string().min(1).optional(),
    edgeId: z.string().refine(Types.ObjectId.isValid),
    label: z.string().trim().max(MAX_EDGE_LABEL_LENGTH).nullable(),
  }),
  z.object({
    kind: z.literal("delete"),
    mutationId: z.string().min(1).optional(),
    edgeId: z.string().refine(Types.ObjectId.isValid),
  }),
]);

// Note revisions form an independent timeline from the slate activity stream.
slatesRouter.get(
  "/:slateId/notes/:nodeId/history",
  validateRequest(
    z.object({
      params: z.object({
        slateId: z.string().refine(Types.ObjectId.isValid),
        nodeId: z.string().refine(Types.ObjectId.isValid),
      }),
      query: CursorPageQuery,
    }),
    (req) => ({ params: req.params, query: req.query }),
    async (_req, res, { params, query }) => {
      if (!(await NodeModel.exists({ _id: params.nodeId, slateId: params.slateId, type: "note" })))
        return sendGeneralError(res, 404, "Note not found.");
      const cursor = query.cursor
        ? await NoteRevisionModel.findOne({
            _id: query.cursor,
            slateId: params.slateId,
            nodeId: params.nodeId,
          })
            .select("createdAt")
            .lean()
        : null;
      if (query.cursor && !cursor)
        return sendGeneralError(res, 400, "Invalid note history cursor.");
      const filter = cursor
        ? {
            slateId: params.slateId,
            nodeId: params.nodeId,
            $or: [
              { createdAt: { $lt: cursor.createdAt } },
              { createdAt: cursor.createdAt, _id: { $lt: cursor._id } },
            ],
          }
        : { slateId: params.slateId, nodeId: params.nodeId };
      const rows = await NoteRevisionModel.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .limit(query.limit + 1)
        .lean();
      const hasMore = rows.length > query.limit;
      const revisions = rows.slice(0, query.limit);
      sendSuccess(res, 200, "Note history retrieved.", {
        revisions: revisions.map((revision) => ({
          id: revision._id.toString(),
          actorId: revision.actorId,
          actorName: revision.actorName,
          content: revision.content,
          color: revision.color ?? DEFAULT_NOTE_COLOR,
          dimensions: revision.dimensions,
          sourceRevisionId: revision.sourceRevisionId ?? null,
          createdAt: revision.createdAt.toISOString(),
        })),
        nextCursor: hasMore ? revisions.at(-1)?._id.toString() : null,
      });
    },
    [requireSlateAccess("viewer")],
  ),
);

slatesRouter.post(
  "/:slateId/notes/:nodeId/history/:revisionId/restore",
  validateRequest(
    z.object({
      params: z.object({
        slateId: z.string().refine(Types.ObjectId.isValid),
        nodeId: z.string().refine(Types.ObjectId.isValid),
        revisionId: z.string().refine(Types.ObjectId.isValid),
      }),
    }),
    (req) => ({ params: req.params }),
    async (req, res, { params }) => {
      const actor = req.user;
      if (!actor) return sendGeneralError(res, 401, "Authentication required");
      const source = await NoteRevisionModel.findOne({
        _id: params.revisionId,
        slateId: params.slateId,
        nodeId: params.nodeId,
      }).lean();
      if (!source) return sendGeneralError(res, 404, "Note revision not found.");
      const slateNode = await NodeModel.findOne({
        _id: params.nodeId,
        slateId: params.slateId,
        type: "note",
      }).lean();
      const current = slateNode && (await NoteModel.findOne({ nodeId: params.nodeId }).lean());
      if (!current) return sendGeneralError(res, 404, "Note not found.");
      const generation = (current.collaborationGeneration ?? 0) + 1;
      const node = await NoteModel.findOneAndUpdate(
        {
          nodeId: params.nodeId,
          collaborationGeneration: current.collaborationGeneration ?? 0,
        },
        {
          $set: {
            content: source.content,
            color: source.color ?? DEFAULT_NOTE_COLOR,
            dimensions: source.dimensions ?? DEFAULT_NOTE_DIMENSIONS,
            collaborationState: null,
            collaborationVersion: 0,
            collaborationSeedOwner: null,
            collaborationSeedAt: null,
            updatedBy: actor.id,
            historyRedoIds: [],
            collaborationGeneration: generation,
            historyUndoIds: current.currentRevisionId
              ? [...(current.historyUndoIds ?? []), current.currentRevisionId]
              : (current.historyUndoIds ?? []),
          },
          $inc: { version: 1 },
        },
        { returnDocument: "after" },
      ).lean();
      if (!node) return sendGeneralError(res, 404, "Note not found.");
      const restoredRevision = await NoteRevisionModel.create({
        slateId: params.slateId,
        nodeId: params.nodeId,
        actorId: actor.id,
        actorName: actor.name,
        content: source.content,
        color: source.color ?? DEFAULT_NOTE_COLOR,
        dimensions: source.dimensions ?? DEFAULT_NOTE_DIMENSIONS,
        sourceRevisionId: source._id.toString(),
        generation,
      });
      await NoteModel.updateOne(
        {
          nodeId: params.nodeId,
          collaborationGeneration: generation,
          version: node.version,
          content: node.content,
        },
        { $set: { currentRevisionId: String(restoredRevision) } },
      );
      publishNoteHistoryReset(params.slateId, params.nodeId, node.collaborationGeneration);
      await publishSlateChanged(params.slateId);
      sendSuccess(res, 200, "Note revision restored.", {
        revisionId: String(restoredRevision),
        content: node.content,
        generation: node.collaborationGeneration,
      });
    },
    [requireSlateAccess("editor")],
  ),
);

slatesRouter.post(
  "/:slateId/notes/:nodeId/history/step",
  validateRequest(
    z.object({
      params: z.object({
        slateId: z.string().refine(Types.ObjectId.isValid),
        nodeId: z.string().refine(Types.ObjectId.isValid),
      }),
      body: z.object({ direction: z.enum(["undo", "redo"]) }),
    }),
    (req) => ({ params: req.params, body: req.body }),
    async (req, res, { params, body }) => {
      const actor = req.user;
      if (!actor) return sendGeneralError(res, 401, "Authentication required");
      const slateNode = await NodeModel.findOne({
        _id: params.nodeId,
        slateId: params.slateId,
        type: "note",
      }).lean();
      const note = slateNode && (await NoteModel.findOne({ nodeId: params.nodeId }).lean());
      if (!note) return sendGeneralError(res, 404, "Note not found.");
      const undoIds = [...(note.historyUndoIds ?? [])];
      const redoIds = [...(note.historyRedoIds ?? [])];
      const targetId = body.direction === "undo" ? undoIds.pop() : redoIds.pop();
      if (!targetId)
        return sendGeneralError(res, 409, `Nothing to ${body.direction} for this note.`);
      const target = await NoteRevisionModel.findOne({
        _id: targetId,
        slateId: params.slateId,
        nodeId: params.nodeId,
      }).lean();
      if (!target) return sendGeneralError(res, 409, "This note revision is unavailable.");
      const currentId = note.currentRevisionId;
      if (currentId) (body.direction === "undo" ? redoIds : undoIds).push(currentId);
      const generation = (note.collaborationGeneration ?? 0) + 1;
      const restored = await NoteModel.findOneAndUpdate(
        {
          nodeId: params.nodeId,
          collaborationGeneration: note.collaborationGeneration ?? 0,
        },
        {
          $set: {
            content: target.content,
            color: target.color ?? DEFAULT_NOTE_COLOR,
            dimensions: target.dimensions,
            updatedBy: actor.id,
            collaborationState: null,
            collaborationVersion: 0,
            collaborationSeedOwner: null,
            collaborationSeedAt: null,
            collaborationGeneration: generation,
            historyUndoIds: undoIds,
            historyRedoIds: redoIds,
          },
          $inc: { version: 1 },
        },
        { returnDocument: "after" },
      ).lean();
      if (!restored)
        return sendGeneralError(res, 409, "The note changed while history was being restored.");
      const revision = await NoteRevisionModel.create({
        slateId: params.slateId,
        nodeId: params.nodeId,
        actorId: actor.id,
        actorName: actor.name,
        content: restored.content,
        color: restored.color ?? DEFAULT_NOTE_COLOR,
        dimensions: restored.dimensions ?? DEFAULT_NOTE_DIMENSIONS,
        sourceRevisionId: target._id.toString(),
        generation,
      });
      await NoteModel.updateOne(
        {
          nodeId: params.nodeId,
          collaborationGeneration: generation,
          version: restored.version,
          content: restored.content,
        },
        { $set: { currentRevisionId: String(revision) } },
      );
      publishNoteHistoryReset(params.slateId, params.nodeId, generation);
      await publishSlateChanged(params.slateId);
      sendSuccess(res, 200, `Note history ${body.direction} completed.`, {
        content: restored.content,
        revisionId: String(revision),
        generation,
      });
    },
    [requireSlateAccess("editor")],
  ),
);

// Save one connection change at a time so offline retries and repeated requests do not duplicate edges.
slatesRouter.post(
  "/:slateId/edges",
  validateRequest(
    z.object({ params: Params, body: EdgeChange }),
    (req) => ({ params: req.params, body: req.body }),
    async (req, res, { params, body }) => {
      const slateId = params.slateId;
      const actor = req.user;
      if (!actor) return sendGeneralError(res, 401, "Authentication required");
      if (body.mutationId) {
        const { mutationId, ...change } = body;
        const result = await applySlateMutationOnSlate(
          slateId,
          { entity: "edge", mutationId, change },
          { id: actor.id, name: actor.name },
        );
        return sendSuccess(res, body.kind === "create" ? 201 : 200, "Connection saved.", result);
      }
      let before: ReturnType<typeof edgeSnapshot> | null = null;
      let after: ReturnType<typeof edgeSnapshot> | null = null;
      let action: "edge.created" | "edge.updated" | "edge.deleted";

      if (body.kind === "create") {
        // A connection must stay on this slate and join two different notes that are already here.
        if (body.edge.slateId !== slateId)
          return sendGeneralError(res, 400, "Connection belongs to another slate");
        if (body.edge.sourceNodeId === body.edge.targetNodeId)
          return sendGeneralError(res, 400, "A note cannot connect to itself");
        const existingById = await SlateEdgeModel.findOne({ _id: body.edge.id, slateId });
        if (existingById) {
          const existing = edgeSnapshot(existingById);
          if (
            existing.sourceNodeId !== body.edge.sourceNodeId ||
            existing.targetNodeId !== body.edge.targetNodeId
          ) {
            return sendGeneralError(res, 409, "Connection ID is already in use");
          }
          return sendSuccess(res, 200, "Connection already saved.", { edge: existing });
        }
        const endpoints = await SlatePlacementModel.countDocuments({
          slateId,
          nodeId: { $in: [body.edge.sourceNodeId, body.edge.targetNodeId] },
        });
        if (endpoints !== 2)
          return sendGeneralError(
            res,
            400,
            "Both connection endpoints must be notes on this slate",
          );
        if (
          await SlateEdgeModel.exists({
            slateId,
            sourceNodeId: body.edge.sourceNodeId,
            targetNodeId: body.edge.targetNodeId,
          })
        ) {
          return sendGeneralError(res, 409, "Those notes are already connected in that direction");
        }
        const created = await SlateEdgeModel.create({
          _id: new Types.ObjectId(body.edge.id),
          slateId,
          sourceNodeId: body.edge.sourceNodeId,
          targetNodeId: body.edge.targetNodeId,
          ...(body.edge.label && { label: body.edge.label }),
        });
        after = edgeSnapshot(created);
        action = "edge.created";
      } else {
        const current = await SlateEdgeModel.findOne({ _id: body.edgeId, slateId });
        if (!current) {
          if (body.kind === "delete" || body.kind === "update") {
            return sendSuccess(res, 200, "Connection is already removed.", { edge: null });
          }
          return sendGeneralError(res, 404, "Connection not found");
        }
        before = edgeSnapshot(current);
        if (body.kind === "update") {
          if ((current.label ?? null) === body.label) {
            return sendSuccess(res, 200, "Connection label already saved.", { edge: before });
          }
          if (body.label === null || body.label.length === 0) current.set("label", undefined);
          else current.label = body.label;
          await current.save();
          after = edgeSnapshot(current);
          action = "edge.updated";
        } else {
          await SlateEdgeModel.deleteOne({ _id: body.edgeId, slateId });
          action = "edge.deleted";
        }
      }

      // A fresh edit branches history, so actions previously undone can no longer be replayed.
      await SlateHistoryModel.updateMany(
        { slateId, historyAction: "undo", redoAvailable: true },
        { $set: { redoAvailable: false } },
      );
      const recordEdge = after ?? before;
      if (!recordEdge) return sendGeneralError(res, 500, "Could not save connection");
      await recordSlateActivity({
        slateId,
        actorId: actor.id,
        actorName: actor.name,
        action,
        nodeId: recordEdge.sourceNodeId,
        summary:
          action === "edge.created"
            ? "connected two notes"
            : action === "edge.updated"
              ? "updated a connection label"
              : "removed a connection",
        before,
        after,
        nodeVersion: null,
      });
      await publishSlateChanged(slateId);
      return sendSuccess(res, body.kind === "create" ? 201 : 200, "Connection saved.", {
        edge: after,
      });
    },
    [requireSlateAccess("editor")],
  ),
);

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

slatesRouter.get(
  "/:slateId/activity",
  validateRequest(
    z.object({ params: Params, query: CursorPageQuery }),
    (req) => ({ params: req.params, query: req.query }),
    async (_req, res, { params, query }) => {
      const slateId = params.slateId;
      const cursor = query.cursor
        ? await SlateActivityModel.findOne({ _id: query.cursor, slateId })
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
      const rows = await SlateActivityModel.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .limit(query.limit + 1)
        .lean();
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      sendSuccess(res, 200, "Slate activity retrieved.", {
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

// Slate writes and their activity records share one endpoint so the feed only shows saved changes.
slatesRouter.post(
  "/:slateId/changes",
  validateRequest(
    z.object({ params: Params, body: Change }),
    (req) => ({ params: req.params, body: req.body }),
    async (req, res, { params, body }) => {
      const actor = req.user;
      if (!actor) return sendGeneralError(res, 401, "Authentication required");
      const { mutationId, ...change } = body;
      const result = await applySlateMutationOnSlate(
        params.slateId,
        { entity: "slate", mutationId, change },
        { id: actor.id, name: actor.name },
      );
      return sendSuccess(res, body.kind === "create" ? 201 : 200, "Slate change saved.", result);
    },
    [requireSlateAccess("editor")],
  ),
);
