import { sanitize } from "isomorphic-dompurify";

export const NOTE_CONTENT_CLASS_NAME = "note-content prose prose-sm prose-notes max-w-none";

const NOTE_HTML_TAGS = [
  "blockquote",
  "br",
  "code",
  "em",
  "h1",
  "h2",
  "h3",
  "hr",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "strong",
  "ul",
];

export function sanitizeNoteContent(content: string): string {
  return sanitize(content, {
    ALLOWED_TAGS: NOTE_HTML_TAGS,
    ALLOWED_ATTR: [],
  });
}
