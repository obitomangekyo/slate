import { MAX_NOTE_TEXT_LENGTH } from "@slate/shared";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { cn } from "cn";
import {
  Bold,
  Italic,
  List,
  ListSelect,
  RedoAction,
  Strikethrough,
  Text,
  UndoAction,
} from "iconoir-react";
import {
  type ComponentProps,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
} from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "#/components/ui/tooltip";
import { NOTE_CONTENT_CLASS_NAME } from "#/features/board/note-content";

type TooltipRender = Exclude<
  NonNullable<ComponentProps<typeof TooltipTrigger>["render"]>,
  ReactElement
>;

// StarterKit supplies familiar text and list tools; CharacterCount keeps notes
// within the shared limit, and Placeholder shows where to begin typing.
const EDITOR_EXTENSIONS = [
  StarterKit,
  CharacterCount.configure({ limit: MAX_NOTE_TEXT_LENGTH }),
  Placeholder.configure({ placeholder: "A good idea starts here…" }),
];

interface RichTextEditorProps {
  content: string;
  onChange: (content: string) => void;
  onBlur: () => void;
  onEscape: () => void;
}

export function RichTextEditor({ content, onChange, onBlur, onEscape }: RichTextEditorProps) {
  const handleUpdate = useCallback(
    // The store sanitizes this HTML before keeping or displaying it.
    ({ editor }: { editor: { getHTML: () => string } }) => onChange(editor.getHTML()),
    [onChange],
  );
  const handleBlur = useCallback(() => onBlur(), [onBlur]);
  const keepEditorFocus = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    // Keep the text selection in place while a formatting button is clicked.
    event.preventDefault();
  }, []);

  const editor = useEditor({
    immediatelyRender: false,
    autofocus: true,
    extensions: EDITOR_EXTENSIONS,
    content: content || "<p></p>",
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
          "note-rich-text-editor text-ink min-h-36 w-full px-4 pt-16 pb-10 text-sm/relaxed outline-none select-text",
          NOTE_CONTENT_CLASS_NAME,
        ),
      },
    },
  });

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

  if (!editor) return null;

  const characterCount = editor.storage.characterCount.characters();

  return (
    // Stack the editor, floating controls and counter in one grid cell. The
    // raised-paper fill stays opaque over the canvas dots.
    <div className="bg-paper-raised z-10 col-start-1 row-start-1 grid grid-cols-1 grid-rows-1 overflow-visible rounded-md">
      <EditorContent editor={editor} className="col-start-1 row-start-1 min-h-36" />

      <div
        role="toolbar"
        aria-label="Note formatting"
        className="border-line bg-paper-raised z-20 col-start-1 row-start-1 m-2 flex h-fit w-max max-w-[calc(100vw-1rem)] items-center justify-between gap-2 overflow-x-auto rounded-lg border p-1.5 shadow-[0_6px_18px_rgb(24_38_43/12%)]"
      >
        <div className="flex min-w-0 items-center gap-1">
          <div className="bg-paper flex items-center gap-0.5 rounded-md p-0.5">
            <EditorToolButton
              label="Heading"
              active={editor.isActive("heading", { level: 2 })}
              onMouseDown={keepEditorFocus}
              onClick={handleHeading}
            >
              <Text />
            </EditorToolButton>
            <span aria-hidden="true" className="bg-line mx-0.5 h-4 w-px" />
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
            <span aria-hidden="true" className="bg-line mx-0.5 h-4 w-px" />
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
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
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
        </div>
      </div>

      <span className="border-line bg-paper-raised text-muted z-20 col-start-1 row-start-1 mr-2 mb-2 flex h-fit items-center gap-1.5 self-end justify-self-end rounded-full border px-2.5 py-1 text-[10px] tabular-nums shadow-sm">
        <span aria-hidden="true" className="bg-mineral size-1.5 rounded-full" />
        {characterCount.toLocaleString()} / {MAX_NOTE_TEXT_LENGTH.toLocaleString()}
      </span>
    </div>
  );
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
      <button
        {...props}
        type="button"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onMouseDown={onMouseDown}
        onClick={onClick}
        className={cn(
          "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-sm transition-colors [&_svg]:size-4",
          active
            ? "bg-mineral/15 text-mineral-dark"
            : "text-muted hover:bg-paper-raised hover:text-ink",
          disabled && "cursor-not-allowed opacity-35",
        )}
      >
        {children}
      </button>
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
