import {
  DEFAULT_NOTE_COLOR,
  DEFAULT_NOTE_DIMENSIONS,
  joinSlateNodes,
  SlateNodeSchema,
} from "@slate/shared";
import { NodeModel } from "#/models/node";
import { NoteModel } from "#/models/note";
import { SlatePlacementModel } from "#/models/slatePlacement";

// Follow each placement to its generic node, then load the note extension for note nodes.
export async function readSlateRecords(slateId: string, includeVotes = true) {
  const placements = await SlatePlacementModel.find({ slateId }).sort({ _id: 1 }).lean();
  const nodes = await NodeModel.find({
    _id: { $in: placements.map((item) => item.nodeId) },
    slateId,
  }).lean();
  const noteIds = nodes.filter((node) => node.type === "note").map((node) => node._id);
  const notes = await NoteModel.find({ nodeId: { $in: noteIds } }).lean();
  const nodeIds = new Set(nodes.map((node) => node._id.toString()));
  return {
    nodes: SlateNodeSchema.array().parse(
      joinSlateNodes(
        nodes.map((node) => ({
          id: node._id.toString(),
          slateId: node.slateId.toString(),
          type: node.type,
        })),
        notes.map((note) => ({
          nodeId: note.nodeId.toString(),
          content: note.content,
          dimensions: note.dimensions ?? DEFAULT_NOTE_DIMENSIONS,
          color: note.color ?? DEFAULT_NOTE_COLOR,
          votes: includeVotes ? note.votes : [],
          collaborationGeneration: note.collaborationGeneration ?? 0,
          version: note.version,
          updatedAt: note.updatedAt.toISOString(),
        })),
        placements.flatMap((placement) => {
          if (!nodeIds.has(placement.nodeId.toString())) return [];
          return [
            {
              id: placement._id.toString(),
              slateId: placement.slateId.toString(),
              nodeId: placement.nodeId.toString(),
              position: placement.position ?? { x: 0, y: 0 },
              version: placement.version,
              updatedAt: placement.updatedAt.toISOString(),
            },
          ];
        }),
      ),
    ),
  };
}
