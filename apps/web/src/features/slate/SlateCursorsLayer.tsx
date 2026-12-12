import type { Point, SlateCursorMessage } from "@slate/shared";
import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { SOCKET_EVENTS, slateSocket } from "#/lib/slate-socket";
import type { VisibleWorldBounds } from "./useSlateCamera";

const CURSOR_SEND_INTERVAL_MS = 40;
const CURSOR_ARTWORK_SCALE = 0.032;
const VIEWPORT_LABEL_STYLE = {
  transform: "scale(var(--slate-inverse-zoom, 1)) translate(4px, 4px)",
  transformOrigin: "top left",
} satisfies CSSProperties;
const CURSOR_LAYER_STYLE = { position: "absolute", zIndex: 50 } satisfies CSSProperties;
const CURSOR_MAX_LABEL_WIDTH = 184;
const CURSOR_TEXT_WIDTH_PER_CHARACTER = 5.8;
const CURSOR_MAX_LABEL_CHARACTERS = Math.floor(
  (CURSOR_MAX_LABEL_WIDTH - 14) / CURSOR_TEXT_WIDTH_PER_CHARACTER,
);

export function SlateCursorsLayer({
  slateId,
  viewportRef,
  screenToWorld,
  publishViewportRef,
}: {
  slateId: string;
  viewportRef: RefObject<HTMLDivElement | null>;
  screenToWorld: (x: number, y: number) => Point;
  publishViewportRef: RefObject<(bounds: VisibleWorldBounds) => void>;
}) {
  const [cursorState, setCursorState] = useState<{
    slateId: string;
    cursors: Record<string, SlateCursorMessage>;
  }>({ slateId, cursors: {} });
  const cursors = cursorState.slateId === slateId ? cursorState.cursors : {};
  const pointerRef = useRef<Point | null>(null);
  const pointerTypeRef = useRef<string>("");
  const lastSentAt = useRef(0);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestViewport = useRef<VisibleWorldBounds | null>(null);

  const publish = useCallback(
    (viewport: VisibleWorldBounds | null) => {
      latestViewport.current = viewport;
      if (!slateSocket.connected) return;
      const now = performance.now();
      const send = () => {
        pendingTimer.current = null;
        if (!slateSocket.connected || !latestViewport.current) return;
        lastSentAt.current = performance.now();
        slateSocket.emit(SOCKET_EVENTS.SLATE_CURSOR, {
          slateId,
          viewport: latestViewport.current,
          position:
            pointerTypeRef.current === "mouse" || pointerTypeRef.current === "pen"
              ? pointerRef.current
              : null,
        });
      };
      const delay = Math.max(0, CURSOR_SEND_INTERVAL_MS - (now - lastSentAt.current));
      if (delay === 0) send();
      else if (pendingTimer.current === null) pendingTimer.current = setTimeout(send, delay);
    },
    [slateId],
  );

  useEffect(() => {
    publishViewportRef.current = (bounds) => publish(bounds);
    return () => {
      publishViewportRef.current = () => {};
    };
  }, [publish, publishViewportRef]);

  useEffect(() => {
    const receive = (cursor: SlateCursorMessage) => {
      if (cursor.slateId !== slateId) return;
      setCursorState((current) => {
        const currentCursors = current.slateId === slateId ? current.cursors : {};
        const next = { ...currentCursors };
        if (cursor.viewport) next[cursor.sessionId] = cursor;
        else delete next[cursor.sessionId];
        return { slateId, cursors: next };
      });
    };
    const clear = () => setCursorState({ slateId, cursors: {} });
    slateSocket.on(SOCKET_EVENTS.SLATE_CURSOR, receive);
    slateSocket.on("disconnect", clear);
    return () => {
      slateSocket.off(SOCKET_EVENTS.SLATE_CURSOR, receive);
      slateSocket.off("disconnect", clear);
    };
  }, [slateId]);

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const bounds = viewport?.getBoundingClientRect();
      if (!bounds) return;
      pointerTypeRef.current = event.pointerType;
      pointerRef.current =
        event.pointerType === "mouse" || event.pointerType === "pen"
          ? screenToWorld(event.clientX - bounds.left, event.clientY - bounds.top)
          : null;
      if (latestViewport.current) publish(latestViewport.current);
    };
    const leave = () => {
      pointerRef.current = null;
      if (latestViewport.current) publish(latestViewport.current);
    };
    const viewport = viewportRef.current;
    viewport?.addEventListener("pointermove", move);
    viewport?.addEventListener("pointerleave", leave);
    const reconnect = () => {
      const rect = viewport?.getBoundingClientRect();
      if (!rect) return;
      const topLeft = screenToWorld(0, 0);
      const bottomRight = screenToWorld(rect.width, rect.height);
      publish({
        minX: topLeft.x,
        minY: topLeft.y,
        maxX: bottomRight.x,
        maxY: bottomRight.y,
      });
    };
    slateSocket.on("connect", reconnect);
    const handleSlateJoined = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === slateId) reconnect();
    };
    window.addEventListener("slate:slate-joined", handleSlateJoined);
    reconnect();
    return () => {
      viewport?.removeEventListener("pointermove", move);
      viewport?.removeEventListener("pointerleave", leave);
      slateSocket.off("connect", reconnect);
      window.removeEventListener("slate:slate-joined", handleSlateJoined);
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
      if (slateSocket.connected)
        slateSocket.emit(SOCKET_EVENTS.SLATE_CURSOR, { slateId, viewport: null, position: null });
    };
  }, [publish, screenToWorld, slateId, viewportRef]);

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
        if (!cursor.viewport) return [];
        const { minX, minY, maxX, maxY } = cursor.viewport;
        const label = truncateMiddle(cursor.name, CURSOR_MAX_LABEL_CHARACTERS);
        const textWidth = label.length * CURSOR_TEXT_WIDTH_PER_CHARACTER;
        const labelWidth = Math.max(34, Math.min(CURSOR_MAX_LABEL_WIDTH, textWidth + 14));
        return (
          <g key={cursor.sessionId}>
            <rect
              x={minX}
              y={minY}
              width={maxX - minX}
              height={maxY - minY}
              fill="none"
              stroke={cursor.color}
              strokeWidth="1.5"
              strokeOpacity="0.58"
              strokeDasharray="8 5"
              vectorEffect="non-scaling-stroke"
            />
            <g transform={`translate(${maxX} ${maxY})`}>
              <g style={VIEWPORT_LABEL_STYLE}>
                <rect
                  width={labelWidth}
                  height="18"
                  rx="5"
                  fill={cursor.color}
                  fillOpacity="0.84"
                />
                <text
                  x="7.5"
                  y="12.5"
                  fill={getCursorLabelColor(cursor.color)}
                  fillOpacity="0.96"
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
            {cursor.position && (
              <g
                transform={`translate(${cursor.position.x} ${cursor.position.y}) scale(${CURSOR_ARTWORK_SCALE}) translate(-295 -239)`}
                opacity="0.78"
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
            )}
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
