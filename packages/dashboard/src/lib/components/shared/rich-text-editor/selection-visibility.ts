import { AllSelection, TextSelection } from '@tiptap/pm/state';
import { Editor } from '@tiptap/react';

/**
 * The part of the window where the editor can be in view. A scroll container around the editor,
 * such as the page or a dialog, cuts off what it scrolls out, and a sticky header covers it.
 */
export function getVisibleArea(editor: Editor) {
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
export function getVisibleContent(editor: Editor, area = getVisibleArea(editor)) {
    const content = editor.view.dom.getBoundingClientRect();
    return {
        left: Math.max(area.left, content.left),
        top: Math.max(area.top, content.top),
        right: Math.min(area.right, content.right),
        bottom: Math.min(area.bottom, content.bottom),
    };
}

/**
 * The selected text as a DOM range, and the part of the editor content where it can be seen. A box
 * that scrolls sideways inside the editor, such as a wide table, cuts off what it scrolls out.
 */
export function getSelectionView(editor: Editor, content = getVisibleContent(editor)) {
    const { view, state } = editor;
    const visible = { ...content };
    const start = view.domAtPos(state.selection.from);
    const end = view.domAtPos(state.selection.to);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    let box: Node | null = range.commonAncestorContainer;
    while (box && box !== view.dom) {
        if (box instanceof Element && getComputedStyle(box).overflowX !== 'visible') {
            const clip = box.getBoundingClientRect();
            visible.left = Math.max(visible.left, clip.left);
            visible.right = Math.min(visible.right, clip.right);
        }
        box = box.parentNode;
    }
    return { range, visible };
}

/** Whether any line of the selected text is in view. */
export function isRangeInView({ range, visible }: ReturnType<typeof getSelectionView>) {
    // Without layout, as in jsdom, there are no boxes, and Tiptap scrolls as usual
    return [...(range.getClientRects?.() ?? [])].some(
        rect =>
            rect.width > 0 &&
            rect.height > 0 &&
            Math.min(rect.right, visible.right) > Math.max(rect.left, visible.left) &&
            Math.min(rect.bottom, visible.bottom) > Math.max(rect.top, visible.top),
    );
}

function isSelectionInView(editor: Editor) {
    return isRangeInView(getSelectionView(editor));
}

/**
 * Options for Tiptap's `focus()`, which scrolls to the end of the selection one frame later. When
 * some of the selected text is in view, the view stays, so a long selection does not jump to its
 * end. A caret, a selection that is out of view and other kinds of selection still scroll.
 */
export function selectionFocusOptions(editor: Editor) {
    const { selection } = editor.state;
    const keepsView =
        !selection.empty &&
        (selection instanceof TextSelection || selection instanceof AllSelection) &&
        isSelectionInView(editor);
    return { scrollIntoView: !keepsView };
}
