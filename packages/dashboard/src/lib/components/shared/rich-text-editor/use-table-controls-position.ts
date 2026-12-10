import { Editor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';

/**
 * The boxes of the selected table cell and of its table, for table controls with
 * `position: fixed`. Returns `null` while the selection is outside a table.
 *
 * An ancestor with a transform, such as a dialog popup, is the containing block of
 * its fixed descendants, so viewport coordinates do not fit there. The caller puts
 * `originRef` on a fixed element at `top: 0; left: 0`, and the boxes are measured
 * from where that element lands.
 */
export function useTableControlsPosition(editor: Editor | null) {
    const originRef = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState<{ cellRect: DOMRect; tableRect: DOMRect } | null>(null);

    useEffect(() => {
        if (!editor) return;

        const updatePosition = () => {
            try {
                const cell = findSelectedCell(editor);
                const table = cell?.closest('table');
                const origin = originRef.current?.getBoundingClientRect();

                if (!cell || !table || !origin) {
                    setPosition(null);
                    return;
                }

                const fromOrigin = (rect: DOMRect) =>
                    new DOMRect(rect.x - origin.x, rect.y - origin.y, rect.width, rect.height);

                setPosition({
                    cellRect: fromOrigin(cell.getBoundingClientRect()),
                    tableRect: fromOrigin(table.getBoundingClientRect()),
                });
            } catch (error) {
                console.warn('Error calculating table position:', error);
                setPosition(null);
            }
        };

        editor.on('selectionUpdate', updatePosition);
        editor.on('transaction', updatePosition);
        // Scroll events do not bubble. The capture phase also gets those of the page,
        // of a dialog and of the editor itself.
        document.addEventListener('scroll', updatePosition, true);
        window.addEventListener('resize', updatePosition);
        // The editor's wrapper, not `editor.view.dom`: that one throws before the view is mounted.
        const wrapper = originRef.current?.parentElement;
        const resizeObserver = new ResizeObserver(updatePosition);
        if (wrapper) resizeObserver.observe(wrapper);

        updatePosition();

        return () => {
            editor.off('selectionUpdate', updatePosition);
            editor.off('transaction', updatePosition);
            document.removeEventListener('scroll', updatePosition, true);
            window.removeEventListener('resize', updatePosition);
            resizeObserver.disconnect();
        };
    }, [editor]);

    return { originRef, position };
}

function findSelectedCell(editor: Editor) {
    if (!editor.isActive('table')) return null;

    const { $from } = editor.state.selection;
    for (let depth = $from.depth; depth >= 0; depth--) {
        const { name } = $from.node(depth).type;
        if (name === 'tableCell' || name === 'tableHeader') {
            return editor.view.nodeDOM($from.before(depth)) as HTMLElement | null;
        }
    }
    return null;
}
