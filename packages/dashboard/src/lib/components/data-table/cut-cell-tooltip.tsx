import { Tooltip, TooltipContent } from '@/vdb/components/ui/tooltip.js';
import React from 'react';

const CELL_SELECTOR = '[data-slot="fit-to-column"]';
/** The `tooltip-delay` motion token, as the design system's tooltips use it. */
const DELAY = 350;

/**
 * True when visible text in the cell runs past the end of an element that
 * ends its text in an ellipsis. Only the end counts: a badge pulls back into
 * the cell's start padding on purpose. It compares the text's own box with the element's content
 * box: the element's scroll width also counts the padding of a link or a
 * chip, and so is wider than its text.
 */
function isCut(cell: HTMLElement): boolean {
    const range = document.createRange();
    return [cell, ...Array.from(cell.querySelectorAll<HTMLElement>('*'))].some(element => {
        const style = getComputedStyle(element);
        if (style.textOverflow !== 'ellipsis') return false;
        const box = element.getBoundingClientRect();
        const rtl = style.direction === 'rtl';
        const end = rtl
            ? box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
            : box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const parent = node.parentElement;
            if (
                !node.textContent?.trim() ||
                parent?.checkVisibility?.({ visibilityProperty: true }) === false
            ) {
                continue;
            }
            range.selectNodeContents(node);
            const text = range.getBoundingClientRect();
            if (text.width > 0 && (rtl ? text.left < end - 0.5 : text.right > end + 0.5)) return true;
        }
        return false;
    });
}

/**
 * Shows the full text of a list cell that is cut to its column, while the
 * pointer rests on the cell or the cell holds keyboard focus. The cells sit
 * under the row link, which covers the row, so the cell is found by the
 * pointer position. One tooltip serves the whole table.
 */
export function CutCellTooltip({
    ref,
    children,
}: Readonly<{ ref?: React.Ref<HTMLDivElement>; children: React.ReactNode }>) {
    const [cell, setCell] = React.useState<HTMLElement | null>(null);
    const current = React.useRef<HTMLElement | null>(null);
    const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);

    const show = (next: HTMLElement | null, delay: number) => {
        if (next === current.current) return;
        current.current = next;
        clearTimeout(timer.current);
        setCell(null);
        if (next && isCut(next)) timer.current = setTimeout(() => setCell(next), delay);
    };
    React.useEffect(() => () => clearTimeout(timer.current), []);

    const onPointerMove = (event: React.PointerEvent) => {
        // A DOM without layout (unit tests) has no elementsFromPoint.
        if (event.pointerType === 'touch' || typeof document.elementsFromPoint !== 'function') return;
        const next = document
            .elementsFromPoint(event.clientX, event.clientY)
            .find(element => element.matches(CELL_SELECTOR)) as HTMLElement | undefined;
        show(next ?? null, DELAY);
    };
    const onFocus = (event: React.FocusEvent) => {
        if (!(event.target as HTMLElement).matches(':focus-visible')) return;
        show((event.target as HTMLElement).closest<HTMLElement>(CELL_SELECTOR), 0);
    };

    return (
        <div
            ref={ref}
            className="contents"
            onPointerMove={onPointerMove}
            onPointerLeave={() => show(null, 0)}
            onFocus={onFocus}
            onBlur={() => show(null, 0)}
        >
            {children}
            <Tooltip open={cell != null} onOpenChange={open => !open && show(null, 0)}>
                <TooltipContent anchor={cell}>{cell?.textContent}</TooltipContent>
            </Tooltip>
        </div>
    );
}
