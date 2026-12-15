import { useLingui } from '@lingui/react/macro';
import { NodeSelection } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { Editor, posToDOMRect, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { BoldIcon, CodeIcon, ItalicIcon, LinkIcon, StrikethroughIcon, UnderlineIcon } from 'lucide-react';
import { useCallback, useMemo, useRef } from 'react';

import { Separator } from '../../ui/separator.js';

import { ToolbarButton } from './toolbar-button.js';

export interface SelectionBubbleMenuProps {
    editor: Editor;
    onRequestLinkEdit: () => void;
}

/** The gap between the selected text and the menu, in pixels */
const MENU_OFFSET = 6;

const PLUGIN_KEY = 'selectionBubbleMenu';

/**
 * The part of the window where the editor can be in view. A scroll container around the editor,
 * such as the page or a dialog, cuts off what it scrolls out, and a sticky header covers it.
 */
function getVisibleArea(editor: Editor) {
    const viewport = window.visualViewport ?? {
        offsetLeft: 0,
        offsetTop: 0,
        width: window.innerWidth,
        height: window.innerHeight,
    };
    const area = {
        left: viewport.offsetLeft,
        top: viewport.offsetTop,
        right: viewport.offsetLeft + viewport.width,
        bottom: viewport.offsetTop + viewport.height,
    };
    const content = editor.view.dom.getBoundingClientRect();
    let container = editor.view.dom.parentElement;
    while (container && container !== document.body) {
        // Not `hidden`: the editor's own frame has it, and the menu can open outside that frame
        if (/auto|scroll/.test(getComputedStyle(container).overflowY)) {
            const box = container.getBoundingClientRect();
            area.left = Math.max(area.left, box.left);
            area.top = Math.max(area.top, box.top);
            area.right = Math.min(area.right, box.right);
            area.bottom = Math.min(area.bottom, box.bottom);
        }
        // The page header can cover the top of the page's scroll container: the frame around both
        // scrolls too when the browser brings a field into view
        let bar = container.previousElementSibling;
        while (bar) {
            const { position, top } = getComputedStyle(bar);
            if (position === 'sticky' && top !== 'auto') {
                const box = bar.getBoundingClientRect();
                if (box.left < content.right && box.right > content.left) {
                    area.top = Math.max(area.top, box.bottom);
                }
            }
            bar = bar.previousElementSibling;
        }
        container = container.parentElement;
    }
    return area;
}

/** The part of the editor content that is in view. The content has a maximum height and scrolls. */
function getVisibleContent(editor: Editor, area = getVisibleArea(editor)) {
    const content = editor.view.dom.getBoundingClientRect();
    return {
        left: Math.max(area.left, content.left),
        top: Math.max(area.top, content.top),
        right: Math.min(area.right, content.right),
        bottom: Math.min(area.bottom, content.bottom),
    };
}

/**
 * The room the menu may use: as wide as the editor content, and from its top edge to the
 * end of the visible area. The editor toolbar is above that edge, and other fields can
 * be next to the editor, so the menu covers neither.
 */
function getMenuBounds(editor: Editor) {
    const area = getVisibleArea(editor);
    const { left, top, right } = getVisibleContent(editor, area);
    return {
        rootBoundary: {
            x: left,
            y: top,
            width: right - left,
            height: area.bottom - top,
        },
        // Tiptap runs `flip` and `shift` before `offset` (checked in 3.20.4), so they do not
        // count the gap. The padding keeps room for it.
        padding: { top: MENU_OFFSET, bottom: MENU_OFFSET },
    };
}

/** Where a selection is in view. The menu hides when the whole selection is outside it. */
function getSelectionBounds(editor: Editor) {
    const { left, top, right, bottom } = getVisibleContent(editor);
    return { rootBoundary: { x: left, y: top, width: right - left, height: bottom - top } };
}

/** The box of the part of the selected text that is in view, or of all of it when no part is. */
function getVisibleSelectionRect(editor: Editor) {
    const { view, state } = editor;
    const selection = posToDOMRect(view, state.selection.from, state.selection.to);
    const content = getVisibleContent(editor);
    if (selection.bottom <= content.top || selection.top >= content.bottom) {
        return selection;
    }
    const top = Math.max(selection.top, content.top);
    const bottom = Math.min(selection.bottom, content.bottom);
    return new DOMRect(selection.left, top, selection.width, bottom - top);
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

    const shouldShow = useCallback(({ editor: e, element }: { editor: Editor; element: HTMLElement }) => {
        // Tiptap does not cancel its delayed update when the editor goes away
        if (e.isDestroyed) {
            return false;
        }
        const { selection } = e.state;
        // As in the plugin's own check: the menu shows only while the editor or the menu has the focus
        if (!e.view.hasFocus() && !element.contains(document.activeElement)) {
            return false;
        }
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
        if (editor.isDestroyed || editor.state.selection instanceof CellSelection) {
            return null;
        }
        return { getBoundingClientRect: () => getVisibleSelectionRect(editor) };
    }, [editor]);

    const options = useMemo(() => {
        let focusCheck = 0;
        const menuHas = (node: EventTarget | null) =>
            node instanceof Node && !!menuRef.current?.contains(node);
        const editorHas = (node: EventTarget | null) =>
            node instanceof Node && editor.view.dom.contains(node);

        // The plugin has no command to hide the menu. It hides when the editor loses the focus, so
        // this reports that. After a press in the menu the plugin skips one report.
        const hideMenu = () => {
            const blur = { editor, event: new FocusEvent('blur'), transaction: editor.state.tr };
            editor.emit('blur', blur);
            if (menuRef.current?.isConnected) {
                editor.emit('blur', blur);
            }
        };
        const checkFocusLater = (leftMenu: boolean) => {
            cancelAnimationFrame(focusCheck);
            focusCheck = requestAnimationFrame(() => {
                const menu = menuRef.current;
                if (editor.isDestroyed || !menu) {
                    return;
                }
                const active = document.activeElement;
                const scrolledAway = getComputedStyle(menu).visibility === 'hidden';
                if (scrolledAway && (menuHas(active) || (leftMenu && active === document.body))) {
                    // A button that hides loses the focus to the page, and the editor's keys stop working
                    editor.view.focus();
                } else if (!menuHas(active) && !editorHas(active)) {
                    hideMenu();
                }
            });
        };

        // The plugin follows one scroll target, but both the editor and the page can scroll
        const followScroll = ({ target }: Event) => {
            if (editor.isDestroyed || !(target instanceof Node) || !target.contains(editor.view.dom)) {
                return;
            }
            const hadFocus = menuHas(document.activeElement);
            editor.view.dispatch(editor.state.tr.setMeta(PLUGIN_KEY, 'updatePosition'));
            if (hadFocus) {
                checkFocusLater(true);
            }
        };
        // The plugin sees only the editor lose the focus, not a menu button
        const followFocus = ({ target, relatedTarget }: FocusEvent) => {
            if (editor.isDestroyed || (!menuHas(target) && !editorHas(target))) {
                return;
            }
            if (!relatedTarget) {
                // Also when the window loses the focus, or the button hides or goes away
                checkFocusLater(menuHas(target));
            } else if (!menuHas(relatedTarget) && !editorHas(relatedTarget)) {
                hideMenu();
            }
        };
        const startFollowing = () => {
            // Scroll events do not bubble, so the listener uses the capture phase
            document.addEventListener('scroll', followScroll, true);
            document.addEventListener('focusout', followFocus);
        };
        const stopFollowing = () => {
            cancelAnimationFrame(focusCheck);
            document.removeEventListener('scroll', followScroll, true);
            document.removeEventListener('focusout', followFocus);
        };
        return {
            placement: 'top' as const,
            offset: MENU_OFFSET,
            flip: () => getMenuBounds(editor),
            // With no room above or below the selection, the menu covers text, not the toolbar
            shift: () => ({ ...getMenuBounds(editor), crossAxis: true }),
            hide: () => getSelectionBounds(editor),
            onShow: startFollowing,
            onHide: stopFollowing,
            onDestroy: stopFollowing,
        };
    }, [editor]);

    if (!editorState) {
        return null;
    }

    return (
        <BubbleMenu
            ref={menuRef}
            editor={editor}
            pluginKey={PLUGIN_KEY}
            shouldShow={shouldShow}
            getReferencedVirtualElement={getReferencedVirtualElement}
            options={options}
            className="flex items-center gap-0.5 rounded-2xl bg-popover p-1.25 text-popover-foreground shadow-overlay"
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
