// Roles decide whether a collaborator can only view a slate or also edit it.
export const COLLABORATOR_ROLES: readonly ["editor", "viewer"] = ["editor", "viewer"];
export type CollaboratorRole = (typeof COLLABORATOR_ROLES)[number];

// Notes stay at least as large as the rich-text editor's fixed content area.
export const MIN_NOTE_DIMENSIONS: Readonly<{ width: 328; height: 160 }> = {
  width: 328,
  height: 160,
};

// New notes use the same size enforced by resize and edit operations.
export const DEFAULT_NOTE_DIMENSIONS = MIN_NOTE_DIMENSIONS;
// Notes without a custom choice use the paper surface color.
export const DEFAULT_NOTE_COLOR = "#FAF7EF";

// Keep editable text short while allowing its serialized rich text markup through the API.
export const MAX_NOTE_TEXT_LENGTH = 2_000;
export const MAX_NOTE_CONTENT_LENGTH = 128_000;
export const MAX_EDGE_LABEL_LENGTH = 120;
export const MAX_SLATE_TITLE_LENGTH = 100;
// A saved title needs at least one visible character after trimming spaces.
export const MIN_SLATE_TITLE_LENGTH = 1;

// Choose cursor colors from this shared palette to keep them legible on the slate.
export const CURSOR_COLORS: readonly [
  "#36584F",
  "#CE684B",
  "#54776E",
  "#8C5A3C",
  "#4A6B7C",
  "#7A6F3B",
  "#18262B",
  "#65716D",
  "#D2D27A",
  "#6D8C83",
  "#A95E46",
  "#3F5E73",
  "#73556F",
  "#9A7A3A",
] = [
  "#36584F", // Deep mineral
  "#CE684B", // Clay
  "#54776E", // Mineral
  "#8C5A3C", // Umber
  "#4A6B7C", // Slate blue-grey
  "#7A6F3B", // Olive ochre
  "#18262B", // Ink
  "#65716D", // Muted
  "#D2D27A", // Citron
  "#6D8C83", // Mineral sage
  "#A95E46", // Terracotta
  "#3F5E73", // Ink blue
  "#73556F", // Muted plum
  "#9A7A3A", // Ochre
];

// Keep these limits in the shared package so forms and API validation agree.
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const MAX_USER_NAME_LENGTH = 60;
