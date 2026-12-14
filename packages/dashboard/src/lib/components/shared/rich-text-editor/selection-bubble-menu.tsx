import { useLingui } from '@lingui/react/macro';
import { NodeSelection } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { Editor, posToDOMRect, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { BoldIcon, CodeIcon, ItalicIcon, LinkIcon, StrikethroughIcon, UnderlineIcon } from 'lucide-react';
import { useCallback, useRef } from 'react';

import { Separator } from '../../ui/separator.js';

import { ToolbarButton } from './toolbar-button.js';

export interface SelectionBubbleMenuProps {
    editor: Editor;
    onRequestLinkEdit: () => void;
}

/** The gap between the selected text and the menu, in pixels */
const MENU_OFFSET = 6;

/**
 * The room the menu may use: as wide as the editor content, and from its top edge to the
 * end of the visible viewport. The editor toolbar is above that edge, and other fields can
 * be next to the editor, so the menu covers neither.
 */
function getMenuBounds(editor: Editor) {
    const viewport = window.visualViewport ?? {
        offsetLeft: 0,
        offsetTop: 0,
        width: window.innerWidth,
        height: window.innerHeight,
    };
    const content = editor.view.dom.getBoundingClientRect();
    const x = Math.max(viewport.offsetLeft, content.left);
    const y = Math.max(viewport.offsetTop, content.top);
    return {
        rootBoundary: {
            x,
            y,
            width: Math.min(viewport.offsetLeft + viewport.width, content.right) - x,
            height: viewport.offsetTop + viewport.height - y,
        },
        // The plugin adds the offset after it has checked the room
        padding: { top: MENU_OFFSET, bottom: MENU_OFFSET },
    };
}

/**
 * The box of the selected text that is in view. A long editor scrolls its content, and
 * the rest of the selection is then outside the editor.
 */
function getVisibleSelectionRect(editor: Editor) {
    const { view, state } = editor;
    const { left, top, width, bottom } = posToDOMRect(view, state.selection.from, state.selection.to);
    const content = view.dom.getBoundingClientRect();
    const clampToContent = (y: number) => Math.min(Math.max(y, content.top), content.bottom);
    return new DOMRect(left, clampToContent(top), width, clampToContent(bottom) - clampToContent(top));
}

export function SelectionBubbleMenu({ editor, onRequestLinkEdit }: Readonly<SelectionBubbleMenuProps>) {
    const { t } = useLingui();
    const menuRef = useRef<HTMLDivElement>(null);

    const editorState = useEditorState({
        editor,
        selector: context => ({
            isBold: context.editor.isActive('bold'),
            isItalic: context.editor.isActive('italic'),
            isUnderline: context.editor.isActive('underline'),
            isStrike: context.editor.isActive('strike'),
            isCode: context.editor.isActive('code'),
            isLink: context.editor.isActive('link'),
        }),
    });

    const shouldShow = useCallback(({ editor: e }: { editor: Editor }) => {
        const { selection } = e.state;
        if (!e.isEditable || selection.empty) {
            return false;
        }
        if (selection instanceof NodeSelection) {
            return false;
        }
        // The link bubble menu takes over when the selection is inside a link
        if (e.isActive('link') || e.isActive('codeBlock')) {
            return false;
        }
        return true;
    }, []);

    const getReferencedVirtualElement = useCallback(() => {
        // The plugin has its own box for selected table cells
        if (editor.state.selection instanceof CellSelection) {
            return null;
        }
        return { getBoundingClientRect: () => getVisibleSelectionRect(editor) };
    }, [editor]);

    if (!editorState) {
        return null;
    }

    return (
        <BubbleMenu
            ref={menuRef}
            editor={editor}
            pluginKey="selectionBubbleMenu"
            shouldShow={shouldShow}
            getReferencedVirtualElement={getReferencedVirtualElement}
            options={{
                placement: 'top',
                offset: MENU_OFFSET,
                flip: () => getMenuBounds(editor),
                // With no room above or below the selection, the menu covers text, not the toolbar
                shift: () => ({ ...getMenuBounds(editor), crossAxis: true }),
                // Before the link form in the DOM, whichever opens first. The form can open in the
                // same place, and the `has-` class then hides this menu until the form closes.
                onShow: () => menuRef.current && editor.view.dom.after(menuRef.current),
            }}
            className="flex items-center gap-0.5 rounded-2xl bg-popover p-1.25 text-popover-foreground shadow-overlay has-[~[data-testid=link-bubble-menu]]:invisible!"
            data-testid="selection-bubble-menu"
        >
            <ToolbarButton
                label={t`Bold`}
                shortcut="mod+B"
                isActive={editorState.isBold}
                onClick={() => editor.chain().focus().toggleBold().run()}
            >
                <BoldIcon className="h-4 w-4" />
            </ToolbarButton>
            <ToolbarButton
                label={t`Italic`}
                shortcut="mod+I"
                isActive={editorState.isItalic}
                onClick={() => editor.chain().focus().toggleItalic().run()}
            >
                <ItalicIcon className="h-4 w-4" />
            </ToolbarButton>
            <ToolbarButton
                label={t`Underline`}
                shortcut="mod+U"
                isActive={editorState.isUnderline}
                onClick={() => editor.chain().focus().toggleUnderline().run()}
            >
                <UnderlineIcon className="h-4 w-4" />
            </ToolbarButton>
            <ToolbarButton
                label={t`Strikethrough`}
                shortcut="mod+shift+S"
                isActive={editorState.isStrike}
                onClick={() => editor.chain().focus().toggleStrike().run()}
            >
                <StrikethroughIcon className="h-4 w-4" />
            </ToolbarButton>
            <ToolbarButton
                label={t`Inline code`}
                shortcut="mod+E"
                isActive={editorState.isCode}
                onClick={() => editor.chain().focus().toggleCode().run()}
            >
                <CodeIcon className="h-4 w-4" />
            </ToolbarButton>
            <Separator orientation="vertical" className="mx-0.5" />
            <ToolbarButton label={t`Link`} isActive={editorState.isLink} onClick={onRequestLinkEdit}>
                <LinkIcon className="h-4 w-4" />
            </ToolbarButton>
        </BubbleMenu>
    );
}
