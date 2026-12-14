import {
  DEFAULT_NOTE_COLOR,
  DEFAULT_NOTE_DIMENSIONS,
  MAX_NOTE_CONTENT_LENGTH,
} from "@slate/shared";
import mongoose from "mongoose";
import * as Y from "yjs";
import { NodeModel } from "#/models/node";
import { NoteModel } from "#/models/note";
import { NoteRevisionModel } from "#/models/noteRevision";

const MAX_COLLABORATION_UPDATE_BYTES = 256 * 1_024;
const MAX_COMPARE_AND_SWAP_ATTEMPTS = 8;
const MAX_STATE_RECOVERY_ATTEMPTS = 3;
const COLLABORATION_COMPACTION_INTERVAL = 100;

export async function loadNoteCollaborationState(slateId: string, nodeId: string) {
  await requireNoteNode(slateId, nodeId);
  return loadNoteCollaborationStateAttempt(slateId, nodeId, 0);
}

async function loadNoteCollaborationStateAttempt(slateId: string, nodeId: string, attempt: number) {
  const node = await NoteModel.findOne({ nodeId }).select("collaborationState").lean();
  if (!node) throw new Error("Note not found.");
  if (!node.collaborationState) return;

  const state = new Uint8Array(node.collaborationState);
  if (isValidCollaborationState(state)) return state;

  // Keep the regular HTML snapshot and let the next editor rebuild the Yjs state from it.
  // Match the corrupt bytes so a concurrent valid update is never overwritten.
  const reset = await NoteModel.updateOne(
    { nodeId, collaborationState: node.collaborationState },
    {
      $set: {
        collaborationState: null,
        collaborationVersion: 0,
        collaborationSeedOwner: null,
        collaborationSeedAt: null,
      },
    },
  );
  if (reset.modifiedCount === 1) return;
  if (attempt + 1 < MAX_STATE_RECOVERY_ATTEMPTS) {
    return loadNoteCollaborationStateAttempt(slateId, nodeId, attempt + 1);
  }

  throw new Error("Could not recover the shared note state.");
}

export async function getNoteCollaborationGeneration(slateId: string, nodeId: string) {
  await requireNoteNode(slateId, nodeId);
  const node = await NoteModel.findOne({ nodeId }).select("collaborationGeneration").lean();
  if (!node) throw new Error("Note not found.");
  return node.collaborationGeneration ?? 0;
}

function isValidCollaborationState(state: Uint8Array) {
  const document = new Y.Doc();
  try {
    Y.applyUpdate(document, state);
    return true;
  } catch {
    return false;
  } finally {
    document.destroy();
  }
}

type ApplyNoteCollaborationUpdateInput = {
  slateId: string;
  nodeId: string;
  update: Uint8Array;
  content: string;
  actorId: string;
  actorName: string;
  generation?: number;
};

export async function applyNoteCollaborationUpdate(input: ApplyNoteCollaborationUpdateInput) {
  const { slateId, nodeId, update, content } = input;
  await requireNoteNode(slateId, nodeId);
  if (update.byteLength === 0 || update.byteLength > MAX_COLLABORATION_UPDATE_BYTES) {
    throw new Error("This shared edit is too large to save.");
  }
  if (content.length > MAX_NOTE_CONTENT_LENGTH) {
    throw new Error("This note has reached its character limit.");
  }

  return applyNoteCollaborationUpdateAttempt(input, 0);
}

async function applyNoteCollaborationUpdateAttempt(
  input: ApplyNoteCollaborationUpdateInput,
  attempt: number,
): Promise<Uint8Array> {
  const { slateId, nodeId, update, content, actorId, actorName, generation = 0 } = input;
  const session = await mongoose.startSession();
  let storedState: Uint8Array | undefined;
  let raced = false;
  try {
    await session.withTransaction(async () => {
      const node = await NoteModel.findOne({ nodeId })
        .select(
          "collaborationState collaborationVersion collaborationGeneration content color dimensions currentRevisionId historyUndoIds",
        )
        .session(session)
        .lean();
      if (!node) throw new Error("Note not found.");
      if ((node.collaborationGeneration ?? 0) !== generation) {
        throw new Error("This note was restored while you were editing. Reopen it to continue.");
      }

      const currentState = node.collaborationState ? new Uint8Array(node.collaborationState) : null;
      const mergedState = currentState ? Y.mergeUpdates([currentState, update]) : update;
      const nextVersion = (node.collaborationVersion ?? 0) + 1;
      storedState =
        nextVersion % COLLABORATION_COMPACTION_INTERVAL === 0
          ? compactCollaborationState(mergedState)
          : mergedState;
      const result = await NoteModel.updateOne(
        {
          nodeId,
          collaborationVersion: node.collaborationVersion ?? null,
          collaborationGeneration: node.collaborationGeneration ?? 0,
        },
        {
          $set: {
            collaborationState: Buffer.from(storedState),
            content,
            updatedBy: actorId,
            historyRedoIds: [],
          },
          $inc: { collaborationVersion: 1 },
        },
        { session },
      );
      if (result.modifiedCount !== 1) {
        raced = true;
        return;
      }

      const latest = await NoteRevisionModel.findOne({ slateId, nodeId })
        .sort({ createdAt: -1, _id: -1 })
        .select("content createdAt")
        .session(session)
        .lean();
      const checkpointDue = !latest || Date.now() - latest.createdAt.getTime() >= 5_000;
      if (!checkpointDue || latest?.content === content) return;

      const [revision] = await NoteRevisionModel.create(
        [
          {
            slateId,
            nodeId,
            actorId,
            actorName,
            content,
            color: node.color ?? DEFAULT_NOTE_COLOR,
            dimensions: node.dimensions ?? DEFAULT_NOTE_DIMENSIONS,
            ...(node.currentRevisionId && { sourceRevisionId: node.currentRevisionId }),
            generation: node.collaborationGeneration ?? 0,
          },
        ],
        { session },
      );
      if (!revision) throw new Error("Note revision was not created.");
      await NoteModel.updateOne(
        {
          nodeId,
          collaborationGeneration: node.collaborationGeneration ?? 0,
          collaborationVersion: nextVersion,
        },
        {
          $set: { currentRevisionId: String(revision), historyRedoIds: [] },
          ...(node.currentRevisionId && { $push: { historyUndoIds: node.currentRevisionId } }),
        },
        { session },
      );
    });
  } finally {
    await session.endSession();
  }
  if (raced && attempt + 1 < MAX_COMPARE_AND_SWAP_ATTEMPTS) {
    return applyNoteCollaborationUpdateAttempt(input, attempt + 1);
  }
  if (raced || !storedState) throw new Error("The shared note is busy. Reconnect and try again.");

  return storedState;
}

function compactCollaborationState(state: Uint8Array) {
  const document = new Y.Doc();
  try {
    Y.applyUpdate(document, state);
    return Y.encodeStateAsUpdate(document);
  } finally {
    document.destroy();
  }
}

async function requireNoteNode(slateId: string, nodeId: string) {
  if (!(await NodeModel.exists({ _id: nodeId, slateId, type: "note" }))) {
    throw new Error("Note not found.");
  }
}
