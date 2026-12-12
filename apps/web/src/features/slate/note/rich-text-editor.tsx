import { MAX_NOTE_TEXT_LENGTH } from "@slate/shared";
import { Collaboration } from "@tiptap/extension-collaboration";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { cn } from "cn";
import {
  Bold,
  Code,
  Italic,
  List,
  ListSelect,
  Minus,
  Quote,
  RedoAction,
  Strikethrough,
  Text,
  TextSquare,
  UndoAction,
} from "iconoir-react";
import {
  type ComponentProps,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import * as Y from "yjs";
import { Button } from "#/components/ui/button";
import { ButtonGroup, ButtonGroupSeparator } from "#/components/ui/button-group";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "#/components/ui/carousel";
import { Tooltip, TooltipContent, TooltipTrigger } from "#/components/ui/tooltip";
import { NOTE_CONTENT_CLASS_NAME } from "#/features/slate/note-content";
import { useSlateStore } from "#/features/slate/useSlateStore";
import { SOCKET_EVENTS, slateSocket } from "#/lib/slate-socket";

type TooltipRender = Exclude<
  NonNullable<ComponentProps<typeof TooltipTrigger>["render"]>,
  ReactElement
>;

// StarterKit supplies familiar text and list tools; CharacterCount keeps notes
// within the shared limit, and Placeholder shows where to begin typing.
const EDITOR_EXTENSIONS = [
  StarterKit.configure({ undoRedo: false }),
  CharacterCount.configure({ limit: MAX_NOTE_TEXT_LENGTH }),
  Placeholder.configure({ placeholder: "A good idea starts here..." }),
];

interface RichTextEditorProps {
  slateId: string;
  nodeId: string;
  content: string;
  onChange: (content: string) => void;
  onBlur: () => void;
  onEscape: () => void;
}

const SERVER_UPDATE_ORIGIN = {};
const EDITOR_CAROUSEL_OPTIONS = { align: "start", dragFree: true } satisfies ComponentProps<
  typeof Carousel
>["opts"];

export function RichTextEditor({
  slateId,
  nodeId,
  content,
  onChange,
  onBlur,
  onEscape,
}: RichTextEditorProps) {
  const [document] = useState(() => new Y.Doc());
  const latestContentRef = useRef(content);
  const joinedGenerationRef = useRef<number | null>(null);
  const [generation, setGeneration] = useState(0);
  const [isReady, setIsReady] = useState(false);
  const [shouldSeed, setShouldSeed] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const setNodeCollaborating = useSlateStore((state) => state.setNodeCollaborating);
  const isPersisted = useSlateStore((state) => state.persistedNodeIds.has(nodeId));

  const handleLocalContentChange = useCallback(
    (nextContent: string) => {
      latestContentRef.current = nextContent;
      onChange(nextContent);
    },
    [onChange],
  );
  const preserveLocalRecovery = useCallback(() => {
    try {
      window.localStorage.setItem(
        `slate-note-recovery:${slateId}:${nodeId}`,
        JSON.stringify({ content: latestContentRef.current, savedAt: new Date().toISOString() }),
      );
    } catch {
      // Keep the restored server revision usable if browser storage is unavailable.
    }
  }, [nodeId, slateId]);

  useEffect(() => {
    latestContentRef.current = content;
  }, [content]);

  useEffect(() => {
    const key = `slate-note-recovery:${slateId}:${nodeId}`;
    const serialized = window.localStorage.getItem(key);
    if (!serialized) return;
    try {
      const recovery = JSON.parse(serialized);
      if (typeof recovery.content !== "string") {
        window.localStorage.removeItem(key);
        return;
      }
      if (
        window.confirm("This note has unsynced text from before a history restore. Recover it?")
      ) {
        handleLocalContentChange(recovery.content);
        window.localStorage.removeItem(key);
      }
    } catch {
      window.localStorage.removeItem(key);
    }
  }, [handleLocalContentChange, nodeId, slateId]);

  useEffect(() => {
    if (!isPersisted) return;
    let disposed = false;
    let retryId: ReturnType<typeof setTimeout> | null = null;

    const handleRemoteUpdate = (message: {
      slateId: string;
      nodeId: string;
      update: Uint8Array;
      content: string;
    }) => {
      if (message.slateId !== slateId || message.nodeId !== nodeId) return;
      setNodeCollaborating(nodeId, true);
      try {
        Y.applyUpdate(document, message.update, SERVER_UPDATE_ORIGIN);
      } catch {
        setConnectionError(
          "This shared note needs to be reinitialized. Close and reopen it to retry.",
        );
        setIsReady(false);
        return;
      }
      onChange(message.content);
      setShouldSeed(false);
      setIsReady(true);
    };
    const join = () => {
      slateSocket.emit(SOCKET_EVENTS.NOTE_COLLABORATION_JOIN, { slateId, nodeId }, (result) => {
        if (disposed) return;
        if (!result.ok) {
          setNodeCollaborating(nodeId, false);
          if (result.error.code === "NOT_READY" && result.error.retryable) {
            retryId = setTimeout(join, 250);
          } else {
            setConnectionError(result.error.message);
          }
          return;
        }
        setConnectionError(null);
        const joinedNote = result.data;
        const joinedGeneration = joinedNote.collaborationGeneration ?? 0;
        if (
          joinedGenerationRef.current !== null &&
          joinedGenerationRef.current !== joinedGeneration
        ) {
          preserveLocalRecovery();
          onBlur();
          return;
        }
        joinedGenerationRef.current = joinedGeneration;
        setGeneration(joinedGeneration);
        if (joinedNote.state) {
          setNodeCollaborating(nodeId, true);
          if (retryId) clearTimeout(retryId);
          try {
            Y.applyUpdate(document, joinedNote.state, SERVER_UPDATE_ORIGIN);
          } catch {
            setConnectionError(
              "This shared note needs to be reinitialized. Close and reopen it to retry.",
            );
            setIsReady(false);
            return;
          }
          setShouldSeed(false);
          setIsReady(true);
        } else if (joinedNote.shouldSeed) {
          setNodeCollaborating(nodeId, true);
          if (retryId) clearTimeout(retryId);
          setShouldSeed(true);
          setIsReady(true);
        } else if (joinedNote.waiting) {
          retryId = setTimeout(join, 1_000);
        }
        // A non-seed editor waits for the initializer's first durable update.
      });
    };
    const handleSeedReleased = (message: { slateId: string; nodeId: string }) => {
      if (message.slateId !== slateId || message.nodeId !== nodeId) return;
      setIsReady(false);
      join();
    };
    const handleHistoryReset = (message: { slateId: string; nodeId: string }) => {
      if (message.slateId !== slateId || message.nodeId !== nodeId) return;
      preserveLocalRecovery();
      // Preserve local text before the old generation is closed; reopening joins the reset state.
      onBlur();
    };

    slateSocket.on(SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE, handleRemoteUpdate);
    slateSocket.on(SOCKET_EVENTS.NOTE_COLLABORATION_SEED_RELEASED, handleSeedReleased);
    slateSocket.on(SOCKET_EVENTS.NOTE_COLLABORATION_RESET, handleHistoryReset);
    slateSocket.on("connect", join);
    if (slateSocket.connected) join();
    else slateSocket.connect();

    return () => {
      disposed = true;
      if (retryId) clearTimeout(retryId);
      slateSocket.off(SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE, handleRemoteUpdate);
      slateSocket.off(SOCKET_EVENTS.NOTE_COLLABORATION_SEED_RELEASED, handleSeedReleased);
      slateSocket.off(SOCKET_EVENTS.NOTE_COLLABORATION_RESET, handleHistoryReset);
      slateSocket.off("connect", join);
      if (slateSocket.connected)
        slateSocket.emit(SOCKET_EVENTS.NOTE_COLLABORATION_LEAVE, { slateId, nodeId });
      setNodeCollaborating(nodeId, false);
    };
  }, [
    document,
    isPersisted,
    nodeId,
    onBlur,
    onChange,
    preserveLocalRecovery,
    setNodeCollaborating,
    slateId,
  ]);

  if (!isPersisted) {
    return <EditorLoadingState label="Setting your note in place" />;
  }

  if (!isReady) {
    return connectionError ? (
      <output className="text-muted min-h-36 px-4 pt-16 text-sm">{connectionError}</output>
    ) : (
      <EditorLoadingState label="Opening the shared page" />
    );
  }

  return (
    <ConnectedRichTextEditor
      content={content}
      document={document}
      generation={generation}
      shouldSeed={shouldSeed}
      slateId={slateId}
      nodeId={nodeId}
      onChange={handleLocalContentChange}
      onBlur={onBlur}
      onEscape={onEscape}
    />
  );
}

function EditorLoadingState({ label }: { label: string }) {
  return (
    <output
      aria-live="polite"
      className="bg-paper-raised grid min-h-36 min-w-0 grid-cols-1 rounded-md p-4 *:[grid-area:1/1]"
    >
      <div aria-hidden="true" className="flex flex-col gap-3 self-center">
        <span className="flex items-center gap-2.5">
          <span className="note-loading-mark border-mineral/30 bg-mineral/10 grid size-7 place-items-center rounded-full border">
            <span className="bg-mineral size-2 rounded-full" />
          </span>
          <span className="flex flex-col gap-1.5">
            <span className="bg-line/55 h-2 w-32 rounded-full" />
            <span className="bg-line/30 h-1.5 w-20 rounded-full" />
          </span>
        </span>
        <span className="bg-line/30 ml-9 h-1.5 w-40 rounded-full" />
      </div>
      <span className="text-muted z-10 self-end text-right text-[10px]">{label}</span>
    </output>
  );
}

function ConnectedRichTextEditor({
  content,
  document,
  generation,
  shouldSeed,
  slateId,
  nodeId,
  onChange,
  onBlur,
  onEscape,
}: RichTextEditorProps & {
  document: Y.Doc;
  generation: number;
  shouldSeed: boolean;
}) {
  const pendingUpdates = useRef<Uint8Array[]>([]);
  const editorRef = useRef<{ getHTML: () => string } | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryDelayRef = useRef(1_000);
  const isSendingRef = useRef(false);
  const isMountedRef = useRef(true);
  const scheduleFlushRef = useRef<() => void>(() => undefined);
  const needsFullSyncRef = useRef(false);
  const deferredFullSyncRef = useRef(false);
  const closeAfterSyncRef = useRef(false);
  const onBlurRef = useRef(onBlur);
  const editorSurfaceRef = useRef<HTMLDivElement>(null);
  const surfacePointerInteractionRef = useRef(false);
  const surfacePointerResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushPendingUpdates = useCallback(
    async (forceFullState = false, sourceEditor?: { getHTML: () => string }) => {
      const currentEditor = sourceEditor ?? editorRef.current;
      if (!currentEditor) return;
      if (!slateSocket.connected) {
        needsFullSyncRef.current = true;
        return;
      }
      if (isSendingRef.current) {
        if (forceFullState) deferredFullSyncRef.current = true;
        return;
      }
      const batchSize = pendingUpdates.current.length;
      if (!forceFullState && batchSize === 0 && !needsFullSyncRef.current) return;
      const request = {
        slateId,
        nodeId,
        // Notes are capped at 2,000 characters, so sending the bounded full
        // document keeps every update independently recoverable if a seed lease
        // expires while an earlier request is still in flight.
        update: Y.encodeStateAsUpdate(document),
        content: currentEditor.getHTML(),
        generation,
      };
      isSendingRef.current = true;
      const sendPromise = emitCollaborationUpdate(request);
      const saved = await sendPromise;
      isSendingRef.current = false;
      if (saved) {
        pendingUpdates.current.splice(0, batchSize);
        needsFullSyncRef.current = deferredFullSyncRef.current;
        retryDelayRef.current = 1_000;
      } else {
        needsFullSyncRef.current = true;
      }
      deferredFullSyncRef.current = false;
      if (
        saved &&
        closeAfterSyncRef.current &&
        pendingUpdates.current.length === 0 &&
        !needsFullSyncRef.current
      ) {
        closeAfterSyncRef.current = false;
        onBlurRef.current();
      }
      if (isMountedRef.current && (needsFullSyncRef.current || pendingUpdates.current.length > 0)) {
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        const retryDelay = saved ? 0 : retryDelayRef.current;
        if (!saved) retryDelayRef.current = Math.min(retryDelayRef.current * 2, 30_000);
        retryTimerRef.current = setTimeout(
          scheduleFlushRef.current,
          slateSocket.connected ? retryDelay : Math.max(retryDelay, 5_000),
        );
      }
    },
    [document, generation, nodeId, slateId],
  );

  const scheduleFlush = useCallback(() => {
    if (!isMountedRef.current) return;
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null;
      flushPendingUpdates();
    }, 80);
  }, [flushPendingUpdates]);

  useEffect(() => {
    onBlurRef.current = onBlur;
    scheduleFlushRef.current = scheduleFlush;
  }, [onBlur, scheduleFlush]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (surfacePointerResetRef.current) clearTimeout(surfacePointerResetRef.current);
    };
  }, []);

  const handleUpdate = useCallback(
    ({ editor }: { editor: { getHTML: () => string } }) => {
      const html = editor.getHTML();
      onChange(html);
      if (pendingUpdates.current.length) scheduleFlush();
    },
    [onChange, scheduleFlush],
  );
  const handleBlur = useCallback(
    ({ event }: { event: globalThis.FocusEvent }) => {
      if (surfacePointerInteractionRef.current) return;
      if (
        event.relatedTarget instanceof Node &&
        editorSurfaceRef.current?.contains(event.relatedTarget)
      )
        return;
      const currentEditor = editorRef.current;
      if (!currentEditor) {
        onBlur();
        return;
      }
      // Keep the note's seed lease and retry loop alive until MongoDB has
      // acknowledged the final full-state snapshot. Unmounting immediately here
      // can release the lease while the server is still applying that update.
      closeAfterSyncRef.current = true;
      flushPendingUpdates(true, currentEditor);
    },
    [flushPendingUpdates, onBlur],
  );
  const handleSurfacePointerDown = useCallback(() => {
    surfacePointerInteractionRef.current = true;
    if (surfacePointerResetRef.current) clearTimeout(surfacePointerResetRef.current);
    surfacePointerResetRef.current = setTimeout(() => {
      surfacePointerInteractionRef.current = false;
      surfacePointerResetRef.current = null;
    }, 0);
  }, []);
  const keepEditorFocus = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    // Keep the text selection in place while a formatting button is clicked.
    event.preventDefault();
  }, []);

  const editor = useEditor({
    immediatelyRender: false,
    autofocus: true,
    extensions: [...EDITOR_EXTENSIONS, Collaboration.configure({ document })],
    onUpdate: handleUpdate,
    onBlur: handleBlur,
    editorProps: {
      handleKeyDown: (_view, event) => {
        if (event.key !== "Escape") return false;
        event.preventDefault();
        onEscape();
        return true;
      },
      attributes: {
        "aria-label": "Note content",
        class: cn(
          "note-rich-text-editor size-full min-w-0 px-4 pt-16 pb-10 text-sm/relaxed outline-none select-text",
          NOTE_CONTENT_CLASS_NAME,
        ),
      },
    },
  });
  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  useEffect(() => {
    const handleDocumentUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin !== SERVER_UPDATE_ORIGIN) {
        pendingUpdates.current.push(update);
        return;
      }
      // The server already persisted this Yjs update; only local changes need sending.
    };
    document.on("update", handleDocumentUpdate);
    return () => document.off("update", handleDocumentUpdate);
  }, [document]);

  useEffect(() => {
    if (!shouldSeed || !editor || document.getXmlFragment("default").length > 0) return;
    // Seed the shared document once from the saved note HTML. The server
    // grants only one client permission to do this for each existing note.
    editor.commands.setContent(content || "<p></p>");
    // This effect runs before the document update listener below is registered.
    // Send the resulting full Yjs state explicitly so the seed itself is not
    // mistaken for a local incremental edit and left unsaved.
    queueMicrotask(() => flushPendingUpdates(true, editor));
  }, [content, document, editor, flushPendingUpdates, shouldSeed]);

  useEffect(() => {
    if (shouldSeed || !editor || !slateSocket.connected) return;
    const html = editor.getHTML();
    onChange(html);
    // Refresh the renderable HTML snapshot from the canonical shared document.
    flushPendingUpdates(true, editor);
  }, [editor, flushPendingUpdates, onChange, shouldSeed]);

  useEffect(() => {
    const handleReconnect = () => {
      if (!editor || !slateSocket.connected) return;
      slateSocket.emit(SOCKET_EVENTS.NOTE_COLLABORATION_JOIN, { slateId, nodeId }, (result) => {
        if (!result.ok) return;
        if (!result.ok) return;
        if (result.data.state) Y.applyUpdate(document, result.data.state, SERVER_UPDATE_ORIGIN);
        if (result.data.state || result.data.shouldSeed) {
          needsFullSyncRef.current = true;
          flushPendingUpdates(true, editor);
        }
      });
    };
    slateSocket.on("connect", handleReconnect);
    return () => {
      slateSocket.off("connect", handleReconnect);
    };
  }, [document, editor, flushPendingUpdates, nodeId, slateId]);

  const handleBold = useCallback(() => editor?.chain().focus().toggleBold().run(), [editor]);
  const handleItalic = useCallback(() => editor?.chain().focus().toggleItalic().run(), [editor]);
  const handleStrike = useCallback(() => editor?.chain().focus().toggleStrike().run(), [editor]);
  const handleHeading = useCallback(
    () => editor?.chain().focus().toggleHeading({ level: 2 }).run(),
    [editor],
  );
  const handleBulletList = useCallback(
    () => editor?.chain().focus().toggleBulletList().run(),
    [editor],
  );
  const handleOrderedList = useCallback(
    () => editor?.chain().focus().toggleOrderedList().run(),
    [editor],
  );
  const handleUndo = useCallback(() => editor?.chain().focus().undo().run(), [editor]);
  const handleRedo = useCallback(() => editor?.chain().focus().redo().run(), [editor]);
  const handleQuote = useCallback(() => editor?.chain().focus().toggleBlockquote().run(), [editor]);
  const handleCodeBlock = useCallback(
    () => editor?.chain().focus().toggleCodeBlock().run(),
    [editor],
  );
  const handleInsertDivider = useCallback(
    () => editor?.chain().focus().setHorizontalRule().run(),
    [editor],
  );
  const handleClearFormatting = useCallback(
    () => editor?.chain().focus().unsetAllMarks().clearNodes().run(),
    [editor],
  );

  if (!editor) return null;

  const characterCount = editor.storage.characterCount.characters();

  return (
    // Stack the editor, floating controls and counter in one grid cell. The
    // raised-paper fill stays opaque over the slate dots.
    <div
      ref={editorSurfaceRef}
      onPointerDownCapture={handleSurfacePointerDown}
      className="isolate grid min-h-36 min-w-0 grid-cols-1 overflow-visible rounded-md *:[grid-area:1/1]"
    >
      <EditorContent editor={editor} className="z-0 min-h-36 max-w-full min-w-0" />

      <Carousel
        opts={EDITOR_CAROUSEL_OPTIONS}
        className="border-line bg-paper-raised z-10 mx-auto mt-2 w-[calc(100%-1rem)] max-w-[calc(100%-1rem)] min-w-0 self-start rounded-lg border shadow-[0_6px_18px_rgb(24_38_43/12%)]"
      >
        <CarouselContent
          role="toolbar"
          aria-label="Note formatting"
          className="items-center gap-1 p-1.5"
        >
          <CarouselItem className="basis-auto">
            <ButtonGroup className="bg-paper flex items-center gap-0.5 rounded-md p-0.5 *:shrink-0">
              <EditorToolButton
                label="Heading"
                active={editor.isActive("heading", { level: 2 })}
                onMouseDown={keepEditorFocus}
                onClick={handleHeading}
              >
                <Text />
              </EditorToolButton>
              <ButtonGroupSeparator orientation="vertical" />
              <EditorToolButton
                label="Bold"
                active={editor.isActive("bold")}
                onMouseDown={keepEditorFocus}
                onClick={handleBold}
              >
                <Bold />
              </EditorToolButton>
              <EditorToolButton
                label="Italic"
                active={editor.isActive("italic")}
                onMouseDown={keepEditorFocus}
                onClick={handleItalic}
              >
                <Italic />
              </EditorToolButton>
              <EditorToolButton
                label="Strikethrough"
                active={editor.isActive("strike")}
                onMouseDown={keepEditorFocus}
                onClick={handleStrike}
              >
                <Strikethrough />
              </EditorToolButton>
              <ButtonGroupSeparator orientation="vertical" />
              <EditorToolButton
                label="Bulleted list"
                active={editor.isActive("bulletList")}
                onMouseDown={keepEditorFocus}
                onClick={handleBulletList}
              >
                <ListSelect />
              </EditorToolButton>
              <EditorToolButton
                label="Numbered list"
                active={editor.isActive("orderedList")}
                onMouseDown={keepEditorFocus}
                onClick={handleOrderedList}
              >
                <List />
              </EditorToolButton>
            </ButtonGroup>
          </CarouselItem>
          <CarouselItem className="basis-auto pl-0">
            <ButtonGroup>
              <EditorToolButton
                label="Undo"
                disabled={!editor.can().undo()}
                onMouseDown={keepEditorFocus}
                onClick={handleUndo}
              >
                <UndoAction />
              </EditorToolButton>
              <EditorToolButton
                label="Redo"
                disabled={!editor.can().redo()}
                onMouseDown={keepEditorFocus}
                onClick={handleRedo}
              >
                <RedoAction />
              </EditorToolButton>
            </ButtonGroup>
          </CarouselItem>
          <CarouselItem className="basis-auto pl-0">
            <ButtonGroup aria-label="More formatting options">
              <EditorToolButton label="Quote" onMouseDown={keepEditorFocus} onClick={handleQuote}>
                <Quote />
              </EditorToolButton>
              <EditorToolButton
                label="Code block"
                onMouseDown={keepEditorFocus}
                onClick={handleCodeBlock}
              >
                <Code />
              </EditorToolButton>
              <EditorToolButton
                label="Insert divider"
                onMouseDown={keepEditorFocus}
                onClick={handleInsertDivider}
              >
                <Minus />
              </EditorToolButton>
              <EditorToolButton
                label="Clear formatting"
                onMouseDown={keepEditorFocus}
                onClick={handleClearFormatting}
              >
                <TextSquare />
              </EditorToolButton>
            </ButtonGroup>
          </CarouselItem>
        </CarouselContent>
        <CarouselPrevious className="-ml-11" />
        <CarouselNext className="-mr-11" />
      </Carousel>

      <span className="border-line bg-paper-raised text-muted z-10 mr-2 mb-2 flex h-fit items-center gap-1.5 self-end justify-self-end rounded-full border px-2.5 py-1 text-[10px] tabular-nums shadow-sm">
        <span aria-hidden="true" className="bg-mineral size-1.5 rounded-full" />
        {characterCount.toLocaleString()} / {MAX_NOTE_TEXT_LENGTH.toLocaleString()}
      </span>
    </div>
  );
}

async function emitCollaborationUpdate(
  request: {
    slateId: string;
    nodeId: string;
    update: Uint8Array;
    content: string;
    generation: number;
  },
  retryAttempt = 0,
): Promise<boolean> {
  const store = useSlateStore.getState();
  store.beginSyncOperation();
  try {
    const result = await slateSocket
      .timeout(10_000)
      .emitWithAck(SOCKET_EVENTS.NOTE_COLLABORATION_UPDATE, request);
    if (result.ok) return true;
    throw new Error(result.error.message);
  } catch (error) {
    if (retryAttempt < 2 && slateSocket.connected) {
      await new Promise((resolve) => setTimeout(resolve, 250 * (retryAttempt + 1)));
      return emitCollaborationUpdate(request, retryAttempt + 1);
    }
    if (import.meta.env.DEV) {
      console.error("Shared note sync failed after retries.", {
        slateId: request.slateId,
        nodeId: request.nodeId,
        error,
      });
    }
    store.setHasQueuedChanges(true);
    return false;
  } finally {
    store.finishSyncOperation();
  }
}

function EditorToolButton({
  label,
  active,
  disabled = false,
  onMouseDown,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onMouseDown: (event: MouseEvent<HTMLButtonElement>) => void;
  onClick: () => void;
  children: ReactNode;
}) {
  const renderTooltipButton: TooltipRender = useCallback(
    (props) => (
      <Button
        {...props}
        type="button"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onMouseDown={onMouseDown}
        onClick={onClick}
        variant="ghost"
        size="icon"
        className={cn(
          active
            ? "bg-mineral/15 text-mineral-dark"
            : "text-muted hover:bg-paper-raised hover:text-ink",
          disabled && "cursor-not-allowed opacity-35",
        )}
      >
        {children}
      </Button>
    ),
    [active, children, disabled, label, onClick, onMouseDown],
  );

  return (
    <Tooltip>
      <TooltipTrigger render={renderTooltipButton} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
