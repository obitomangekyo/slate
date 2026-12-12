import { useCallback } from "react";
import { useSlateStore } from "./useSlateStore";

export function useSlateOrganizationActions(slateId: string) {
  const alignNotes = useCallback(() => {
    const { nodes, moveNode } = useSlateStore.getState();
    const notes = Object.values(nodes).sort(
      (left, right) => left.position.y - right.position.y || left.position.x - right.position.x,
    );
    if (notes.length < 2) return;
    const columns = Math.ceil(Math.sqrt(notes.length));
    const gap = 32;
    const startX = Math.min(...notes.map((note) => note.position.x));
    const startY = Math.min(...notes.map((note) => note.position.y));
    const columnWidths = Array.from({ length: columns }, (_unused, column) =>
      Math.max(
        ...notes
          .filter((_note, index) => index % columns === column)
          .map((note) => note.dimensions.width),
      ),
    );
    const rowHeights = Array.from({ length: Math.ceil(notes.length / columns) }, (_, row) =>
      Math.max(
        ...notes.slice(row * columns, (row + 1) * columns).map((note) => note.dimensions.height),
      ),
    );
    const columnX = columnWidths.map(
      (_, column) =>
        startX + columnWidths.slice(0, column).reduce((sum, width) => sum + width + gap, 0),
    );
    const rowY = rowHeights.map(
      (_, row) => startY + rowHeights.slice(0, row).reduce((sum, height) => sum + height + gap, 0),
    );
    notes.forEach((note, index) => {
      moveNode(note.id, {
        x: columnX[index % columns] ?? startX,
        y: rowY[Math.floor(index / columns)] ?? startY,
      });
    });
  }, []);

  const groupNotesByColor = useCallback(() => {
    const { nodes, moveNode } = useSlateStore.getState();
    const notes = Object.values(nodes);
    if (notes.length < 2) return;
    const colors = [...new Set(notes.map((note) => note.color?.toLowerCase() ?? "#faf7ef"))].sort();
    const startX = Math.min(...notes.map((note) => note.position.x));
    const startY = Math.min(...notes.map((note) => note.position.y));
    let columnX = startX;
    for (const color of colors) {
      const group = notes
        .filter((note) => (note.color?.toLowerCase() ?? "#faf7ef") === color)
        .sort(
          (left, right) => left.position.y - right.position.y || left.position.x - right.position.x,
        );
      if (!group.length) continue;
      let rowY = startY;
      for (const note of group) {
        moveNode(note.id, { x: columnX, y: rowY });
        rowY += note.dimensions.height + 24;
      }
      columnX += Math.max(...group.map((note) => note.dimensions.width)) + 48;
    }
  }, []);

  const summarizeNotes = useCallback(() => {
    const { nodes, createNote, updateNodeContent } = useSlateStore.getState();
    const notes = Object.values(nodes).sort(
      (left, right) => left.position.y - right.position.y || left.position.x - right.position.x,
    );
    if (!notes.length) return;
    const digestItems = notes.map((note) => {
      const text = noteText(note.content).trim().replace(/\s+/g, " ");
      const excerpt = text.split(/(?<=[.!?])\s+/)[0]?.slice(0, 220) || "Untitled note";
      return `<li>${escapeHtml(excerpt)}</li>`;
    });
    const digest = createNote({
      x: Math.max(...notes.map((note) => note.position.x + note.dimensions.width)) + 48,
      y: Math.min(...notes.map((note) => note.position.y)),
    });
    updateNodeContent(digest.id, `<h2>Slate digest</h2><ul>${digestItems.join("")}</ul>`);
  }, []);

  const exportNotes = useCallback(() => {
    const notes = Object.values(useSlateStore.getState().nodes).sort(
      (left, right) => left.position.y - right.position.y || left.position.x - right.position.x,
    );
    const markdown = notes
      .map((note) => {
        const text = noteText(note.content).trim();
        return `## ${text.split("\n")[0] || "Untitled note"}\n\n${text}`;
      })
      .join("\n\n---\n\n");
    const url = URL.createObjectURL(
      new Blob([`# Slate export\n\n${markdown}\n`], { type: "text/markdown;charset=utf-8" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${slateId}-slate.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  }, [slateId]);

  return { alignNotes, groupNotesByColor, summarizeNotes, exportNotes };
}

function noteText(content: string) {
  const template = document.createElement("template");
  template.innerHTML = content;
  return template.content.textContent ?? "";
}

function escapeHtml(text: string) {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return text.replace(/[&<>"']/g, (character) => entities[character] ?? character);
}
