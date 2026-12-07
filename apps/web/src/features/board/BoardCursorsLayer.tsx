import type { BoardCursorMessage, Point } from "@slate/shared";
import { type CSSProperties, type RefObject, useEffect, useState } from "react";
import { boardSocket, SOCKET_EVENTS } from "#/lib/board-socket";

const CURSOR_SEND_INTERVAL_MS = 40;
const CURSOR_ARTWORK_SCALE = 0.032;
const CURSOR_LABEL_OFFSET_X = (690 - 295) * CURSOR_ARTWORK_SCALE + 4;
const CURSOR_LABEL_OFFSET_Y = (685 - 239) * CURSOR_ARTWORK_SCALE + 4;
const CURSOR_LABEL_STYLE = {
  transform: "scale(var(--board-inverse-zoom, 1))",
  transformOrigin: "top left",
} satisfies CSSProperties;
const CURSOR_LAYER_STYLE = { position: "absolute", zIndex: 50 } satisfies CSSProperties;
const CURSOR_MAX_LABEL_WIDTH = 184;
const CURSOR_TEXT_WIDTH_PER_CHARACTER = 5.8;
const CURSOR_MAX_LABEL_CHARACTERS = Math.floor(
  (CURSOR_MAX_LABEL_WIDTH - 14) / CURSOR_TEXT_WIDTH_PER_CHARACTER,
);

export function BoardCursorsLayer({
  slateId,
  viewportRef,
  screenToWorld,
}: {
  slateId: string;
  viewportRef: RefObject<HTMLDivElement | null>;
  screenToWorld: (x: number, y: number) => Point;
}) {
  const [cursors, setCursors] = useState<Record<string, BoardCursorMessage>>({});

  useEffect(() => {
    const receive = (cursor: BoardCursorMessage) => {
      if (cursor.slateId !== slateId) return;
      setCursors((current) => {
        const next = { ...current };
        if (cursor.position) next[cursor.userId] = cursor;
        else delete next[cursor.userId];
        return next;
      });
    };
    boardSocket.on(SOCKET_EVENTS.BOARD_CURSOR, receive);
    return () => {
      boardSocket.off(SOCKET_EVENTS.BOARD_CURSOR, receive);
    };
  }, [slateId]);

  useEffect(() => {
    let lastSentAt = 0;
    const move = (event: PointerEvent) => {
      const now = performance.now();
      if (now - lastSentAt < CURSOR_SEND_INTERVAL_MS || !boardSocket.connected) return;
      lastSentAt = now;
      boardSocket.emit(SOCKET_EVENTS.BOARD_CURSOR, {
        slateId,
        position: screenToWorld(event.clientX, event.clientY),
      });
    };
    const leave = () => {
      if (boardSocket.connected)
        boardSocket.emit(SOCKET_EVENTS.BOARD_CURSOR, { slateId, position: null });
    };
    const viewport = viewportRef.current;
    viewport?.addEventListener("pointermove", move);
    viewport?.addEventListener("pointerleave", leave);
    return () => {
      viewport?.removeEventListener("pointermove", move);
      viewport?.removeEventListener("pointerleave", leave);
      leave();
    };
  }, [screenToWorld, slateId, viewportRef]);

  return (
    <svg
      aria-label="Collaborator cursors"
      className="pointer-events-none absolute inset-0 z-50 overflow-visible"
      style={CURSOR_LAYER_STYLE}
      width="100%"
      height="100%"
      role="img"
    >
      {Object.values(cursors).flatMap((cursor) => {
        if (!cursor.position) return [];
        const { x, y } = cursor.position;
        const label = truncateMiddle(cursor.name, CURSOR_MAX_LABEL_CHARACTERS);
        const textWidth = label.length * CURSOR_TEXT_WIDTH_PER_CHARACTER;
        const labelWidth = Math.max(34, Math.min(CURSOR_MAX_LABEL_WIDTH, textWidth + 14));
        return (
          <g key={cursor.userId}>
            <g
              transform={`translate(${x} ${y}) scale(${CURSOR_ARTWORK_SCALE}) translate(-295 -239)`}
            >
              <path
                d="M 313.89 250.28 L 671.11 463.72 Q 690 475 669.02 481.62 L 526.70 526.57 Q 500 535 482.96 557.22 L 398.39 667.54 Q 385 685 380.65 663.43 L 299.35 260.57 Q 295 239 313.89 250.28 Z"
                fill="var(--color-paper-raised, #fbf8f0)"
              />
              <path
                d="M 322.13 283.00 L 642.87 468.00 Q 655 475 641.56 478.90 L 519.21 514.42 Q 500 520 487.72 535.79 L 403.60 643.95 Q 395 655 391.94 641.34 L 313.06 289.66 Q 310 276 322.13 283.00 Z"
                fill={cursor.color}
              />
            </g>
            <g transform={`translate(${x + CURSOR_LABEL_OFFSET_X} ${y + CURSOR_LABEL_OFFSET_Y})`}>
              <g style={CURSOR_LABEL_STYLE}>
                <rect width={labelWidth} height="18" rx="5" fill={cursor.color} />
                <text
                  x="7.5"
                  y="12.5"
                  fill={getCursorLabelColor(cursor.color)}
                  fontSize="9"
                  fontWeight="600"
                  fontFamily="inherit"
                  textLength={textWidth}
                  lengthAdjust="spacingAndGlyphs"
                >
                  {label}
                </text>
              </g>
            </g>
          </g>
        );
      })}
    </svg>
  );
}

function truncateMiddle(value: string, maxCharacters: number) {
  if (value.length <= maxCharacters) return value;
  const charactersToKeep = maxCharacters - 1;
  const leadingCharacters = Math.ceil(charactersToKeep / 2);
  const trailingCharacters = Math.floor(charactersToKeep / 2);
  return `${value.slice(0, leadingCharacters)}…${value.slice(-trailingCharacters)}`;
}

function getCursorLabelColor(background: string) {
  const match = /^#([\da-f]{6})$/i.exec(background);
  if (!match?.[1]) return "var(--color-paper-raised, #fbf8f0)";
  const red = Number.parseInt(match[1].slice(0, 2), 16);
  const green = Number.parseInt(match[1].slice(2, 4), 16);
  const blue = Number.parseInt(match[1].slice(4, 6), 16);
  const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
  return luminance > 0.58 ? "var(--color-ink, #18262b)" : "var(--color-paper-raised, #fbf8f0)";
}
