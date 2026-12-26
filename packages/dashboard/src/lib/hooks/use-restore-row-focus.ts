import { type AnyRouter, useRouter } from '@tanstack/react-router';
import { type RefObject, useEffect, useRef, useState } from 'react';

/** The row that opened a page: the path of its link, and its place in the list. */
interface OpenedRow {
    path: string;
    index: number;
}

export interface RowFocus {
    /** The row that this history entry of the list opened before. */
    openedRow: OpenedRow | undefined;
    /** The element around the list. Links outside it, such as those of another table, are ignored. */
    container: RefObject<HTMLDivElement | null>;
}

/** Browsers keep about 50 history entries for each tab. */
const MAX_OPENED_ROWS = 50;

/**
 * The opened row by the key of the list's history entry, so a new visit to the list has none. The
 * oldest one is first, and leaves when there are too many.
 */
const openedRows = new Map<string, OpenedRow>();

const getRowLinks = (container: HTMLElement | null) =>
    Array.from(container?.querySelectorAll<HTMLAnchorElement>('[data-slot="data-table-row-link"]') ?? []);

/**
 * Remembers the row whose page the user opens, for {@link useRestoreRowFocus} when the user comes
 * back to this history entry of the list.
 */
export function useRowFocus(enabled: boolean): RowFocus {
    const router: AnyRouter = useRouter();
    const container = useRef<HTMLDivElement>(null);
    const [openedRow] = useState(() =>
        enabled ? openedRows.get(router.latestLocation.state.__TSR_key ?? '') : undefined,
    );
    useEffect(() => {
        if (!enabled) {
            return;
        }
        return router.subscribe('onBeforeNavigate', ({ fromLocation, pathChanged }) => {
            const key = fromLocation?.state.__TSR_key;
            if (!key || !pathChanged) {
                return;
            }
            // From the history, because the links have the base path of the Dashboard too
            const path = router.history.location.pathname;
            const index = getRowLinks(container.current).findIndex(link => link.pathname === path);
            if (index === -1) {
                return;
            }
            openedRows.delete(key);
            openedRows.set(key, { path, index });
            if (openedRows.size > MAX_OPENED_ROWS) {
                openedRows.delete(openedRows.keys().next().value as string);
            }
        });
    }, [enabled, router]);
    return { openedRow, container };
}

/**
 * Focuses the link of the opened row once the list shows it, without a scroll. When the loaded list
 * does not have the row any more, the row in its place gets the focus, or the page if the list is
 * empty. An element that has the focus keeps it.
 */
export function useRestoreRowFocus(rowFocus: RowFocus | undefined, isLoading: boolean) {
    const pending = useRef(rowFocus?.openedRow);
    const focused = useRef<HTMLElement>(undefined);
    // Without dependencies: the rows can change in any render until the list has loaded
    useEffect(() => {
        if (!pending.current) {
            return;
        }
        const { path, index } = pending.current;
        const restore = () => {
            const active = document.activeElement;
            if (active && active !== document.body && active !== focused.current) {
                pending.current = undefined;
                return;
            }
            const links = getRowLinks(rowFocus?.container.current ?? null);
            const link = links.find(candidate => candidate.pathname === path);
            if (link) {
                if (link !== active) {
                    link.focus({ preventScroll: true });
                    focused.current = link;
                }
            } else if (!isLoading) {
                const fallback =
                    links[Math.min(index, links.length - 1)] ?? document.getElementById('main-content');
                fallback?.focus({ preventScroll: true });
            }
            if (!isLoading) {
                pending.current = undefined;
            }
        };
        // After the paint: a focus makes the browser style every row again, and the rows come first
        let timer: ReturnType<typeof setTimeout>;
        const frame = requestAnimationFrame(() => {
            timer = setTimeout(restore);
        });
        return () => {
            cancelAnimationFrame(frame);
            clearTimeout(timer);
        };
    });
}
