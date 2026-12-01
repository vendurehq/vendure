// Not from constants.js: that imports the generated schema enums, which the unit tests cannot load.
import type { AuthContext } from '@/vdb/providers/auth.js';
import { LS_KEY_BOOT_LISTS, LS_KEY_BOOT_SHELL } from '@/vdb/storage-keys.js';
import type { AnyRouter } from '@tanstack/react-router';

/**
 * Removes the boot screen of `index.html`. It covers the cold load from the
 * first paint, so the app's own splash and the pending page of the first route
 * stay hidden behind it, and the user sees one loading screen.
 */
export function removeBootSplash() {
    document.getElementById('boot-splash')?.remove();
    document.documentElement.removeAttribute('data-boot-shell');
    document.documentElement.removeAttribute('data-boot-filters');
    document.documentElement.style.removeProperty('--boot-list-rows');
    document.documentElement.style.removeProperty('--boot-list-body');
}

/**
 * Removes the boot screen once the router has rendered the first page, and
 * returns the cleanup. The router emits `onResolved` from a layout effect, when
 * the page is in the DOM but not painted yet, so the page replaces the boot
 * screen in the same frame.
 */
export function removeBootSplashWhenResolved(router: Pick<AnyRouter, 'state' | 'subscribe'>): () => void {
    if (router.state.status === 'idle' && router.state.resolvedLocation) {
        removeBootSplash();
        return () => undefined;
    }
    const unsubscribe = router.subscribe('onResolved', () => {
        unsubscribe();
        removeBootSplash();
    });
    return unsubscribe;
}

/**
 * What the boot screen of `index.html` needs to draw the app shell: the base
 * path of the app, the text direction of the display language, and the number
 * of Insights filters that extensions register.
 */
export interface BootShellHint {
    base: string;
    dir: 'ltr' | 'rtl';
    filters: number;
}

/**
 * Keeps the boot shell hint under `LS_KEY_BOOT_SHELL` while an administrator is
 * signed in, and removes it on sign-out. The boot screen of `index.html` shows
 * the app shell only when the hint is set and the address is below its base
 * path, so a load that ends on the sign-in page keeps the spinner.
 */
export function rememberBootShell(
    status: AuthContext['status'],
    basepath: string,
    dir: BootShellHint['dir'],
    filters: number,
) {
    try {
        if (status === 'authenticated') {
            const hint: BootShellHint = { base: basepath.replace(/\/+$/, ''), dir, filters };
            localStorage.setItem(LS_KEY_BOOT_SHELL, JSON.stringify(hint));
        } else if (status === 'unauthenticated') {
            localStorage.removeItem(LS_KEY_BOOT_SHELL);
        }
    } catch (e) {
        // Storage can be full or blocked. The next load then shows the spinner.
        console.warn('Failed to store the boot shell hint', e);
    }
}

/**
 * One block of the boot screen's list: `x` from the inline start of the list card's padding box,
 * `y` from the top of its row, and the size and corner radius, in pixels.
 */
export interface BootListBone {
    x: number;
    y: number;
    w: number;
    h: number;
    r: number;
}

/**
 * The loading shape of one list page, which the boot screen of `index.html` draws on a reload of
 * that page. `v` is the shape version; the boot screen ignores any other.
 */
export interface BootListHint {
    v: 1;
    /** The width of the list card's padding box when measured; the boot screen scales by it. */
    width: number;
    /** The column names, as one block per name. */
    head: BootListBone[];
    /** The height of a loading row, its bottom border included. */
    row: number;
    /** The blocks of one loading row. */
    cells: BootListBone[];
    /** The rows of the page at the last visit; 0 for an empty list. */
    rows: number;
    /** The height of the list's body at the last visit: the rows, or the empty state. */
    body: number;
}

/** The most list pages the hint keeps, so local storage does not grow with every list visited. */
const BOOT_LISTS_MAX = 40;
/** The height of a name block in the column-name row, as in the boot screen without a hint. */
const BOOT_HEAD_BONE_HEIGHT = 10;
/** The frames to watch for the loading rows after a page resolves, about two seconds. */
const BOOT_LIST_WATCH_FRAMES = 120;

function readBootLists(): Record<string, Partial<BootListHint>> {
    try {
        const lists = JSON.parse(localStorage.getItem(LS_KEY_BOOT_LISTS) ?? 'null');
        return lists && typeof lists === 'object' && !Array.isArray(lists) ? lists : {};
    } catch {
        return {};
    }
}

/** Merges `patch` into the hint of the list at `path`, as its most recent entry. */
function writeBootList(path: string, patch: Partial<BootListHint>) {
    try {
        const lists = readBootLists();
        const entry = { ...lists[path], ...patch, v: 1 as const };
        delete lists[path];
        lists[path] = entry;
        const paths = Object.keys(lists);
        for (const old of paths.slice(0, Math.max(0, paths.length - BOOT_LISTS_MAX))) {
            delete lists[old];
        }
        localStorage.setItem(LS_KEY_BOOT_LISTS, JSON.stringify(lists));
    } catch (e) {
        // Storage can be full or blocked. The next load then draws the list without rows.
        console.warn('Failed to store the boot list hint', e);
    }
}

/**
 * The path of a list page below the base path, as `index.html` reads it, or null when the
 * address is not a list page: the boot screen draws a list only one segment below the base.
 */
export function bootListPath(pathname: string, basepath: string): string | null {
    const base = basepath.replace(/\/+$/, '');
    if (!(pathname + '/').startsWith(base + '/')) {
        return null;
    }
    const path = pathname.slice(base.length).replace(/^\/+|\/+$/g, '');
    return path && !path.includes('/') ? path : null;
}

/** The list card of the page, when the page is a list. */
function findListCard(): HTMLElement | null {
    return document.querySelector<HTMLElement>('[data-slot=app-shell-main] [data-slot=data-table]');
}

/** The padding box of `card`, which the boot screen positions its blocks in. */
function paddingBox(card: HTMLElement) {
    const rect = card.getBoundingClientRect();
    const style = getComputedStyle(card);
    const left = rect.left + (parseFloat(style.borderLeftWidth) || 0);
    const right = rect.right - (parseFloat(style.borderRightWidth) || 0);
    return { left, right, width: right - left, rtl: style.direction === 'rtl' };
}

const round = (n: number) => Math.round(n * 10) / 10;

function boneOf(
    rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'width' | 'height'>,
    box: ReturnType<typeof paddingBox>,
    top: number,
    radius: number,
): BootListBone {
    return {
        x: round(box.rtl ? box.right - rect.right : rect.left - box.left),
        y: round(rect.top - top),
        w: round(rect.width),
        h: round(rect.height),
        r: round(radius),
    };
}

/** The box of the text in `element`, or null when it has none. */
function textRect(element: Element): DOMRect | null {
    const range = document.createRange();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let first: Node | null = null;
    let last: Node | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.trim()) {
            first ??= node;
            last = node;
        }
    }
    if (!first || !last) {
        return null;
    }
    range.setStartBefore(first);
    range.setEndAfter(last);
    const rect = range.getBoundingClientRect();
    return rect.width > 0 ? rect : null;
}

/**
 * The shape of the list's loading rows and column names, while its first load shows them. Null
 * when the list shows no loading rows: then the rows are loaded, and their shape is not the
 * loading shape.
 */
export function measureListSkeleton(card: HTMLElement): Omit<BootListHint, 'v' | 'rows' | 'body'> | null {
    const headRow = card.querySelector('thead tr');
    const row = card.querySelector('tbody tr');
    if (!headRow || !row?.querySelector('[data-skeleton=line], [data-slot=skeleton]')) {
        return null;
    }
    const box = paddingBox(card);
    const headTop = headRow.getBoundingClientRect().top;
    const head: BootListBone[] = [];
    for (const cell of Array.from(headRow.children)) {
        const text = textRect(cell);
        if (text) {
            const y = text.top + (text.height - BOOT_HEAD_BONE_HEIGHT) / 2;
            const label = { left: text.left, right: text.right, width: text.width };
            head.push(boneOf({ ...label, top: y, height: BOOT_HEAD_BONE_HEIGHT }, box, headTop, 4));
        }
    }
    const rowRect = row.getBoundingClientRect();
    const cells = Array.from(row.querySelectorAll<HTMLElement>('[data-slot=skeleton]'))
        .map(bone => ({
            rect: bone.getBoundingClientRect(),
            radius: getComputedStyle(bone).borderTopLeftRadius,
        }))
        .filter(({ rect }) => rect.width > 0 && rect.height > 0)
        .map(({ rect, radius }) => boneOf(rect, box, rowRect.top, parseFloat(radius) || 0));
    return { width: round(box.width), head, row: round(rowRect.height), cells };
}

/**
 * The rows of the loaded list: the count (0 when the list is empty) and the height of the body.
 * Null while the list still loads.
 */
export function measureListRows(card: HTMLElement): Pick<BootListHint, 'rows' | 'body'> | null {
    const body = card.querySelector('tbody');
    if (!body || body.querySelector('[data-skeleton=line], [data-slot=skeleton]')) {
        return null;
    }
    // An empty list draws one row with one cell that spans the table.
    const rows = Array.from(body.rows).filter(row => !(row.cells.length === 1 && row.cells[0].colSpan > 1));
    return { rows: rows.length, body: round(body.getBoundingClientRect().height) };
}

/**
 * Keeps the loading shape of each list page under `LS_KEY_BOOT_LISTS`, so the boot screen of
 * `index.html` draws a reload of the list in the shape the page then draws: the column names and
 * the loading rows when the page first shows them, and the row count when the user leaves the
 * page or the app. Returns the cleanup.
 */
export function rememberBootLists(router: Pick<AnyRouter, 'basepath' | 'subscribe'>): () => void {
    const pathOf = (pathname: string) => bootListPath(pathname, router.basepath);
    let frame = 0;
    // The table can mount a few frames after the route resolves (a lazy page, a Suspense
    // boundary). Its loading rows show until the list query answers, so watch the frames until
    // they show or the rows have loaded.
    const rememberSkeleton = (framesLeft = BOOT_LIST_WATCH_FRAMES) => {
        cancelAnimationFrame(frame);
        const path = pathOf(location.pathname);
        if (!path) {
            return;
        }
        const card = findListCard();
        const shape = card ? measureListSkeleton(card) : null;
        if (shape) {
            writeBootList(path, shape);
        } else if (framesLeft > 0 && !(card && measureListRows(card))) {
            frame = requestAnimationFrame(() => rememberSkeleton(framesLeft - 1));
        }
    };
    // `path` is below the base path, or null when the page is not a list.
    const rememberRows = (path: string | null) => {
        const card = path ? findListCard() : null;
        const rows = card ? measureListRows(card) : null;
        if (path && rows) {
            writeBootList(path, rows);
        }
    };
    const onPageHide = () => rememberRows(pathOf(location.pathname));
    const unsubscribeResolved = router.subscribe('onResolved', () => rememberSkeleton());
    const unsubscribeNavigate = router.subscribe('onBeforeNavigate', event => {
        // The router's locations are below the base path: it rewrites the base away.
        if (event.fromLocation && event.pathChanged) {
            rememberRows(bootListPath(event.fromLocation.pathname, ''));
        }
    });
    window.addEventListener('pagehide', onPageHide);
    // The first page may be on screen already.
    rememberSkeleton();
    return () => {
        cancelAnimationFrame(frame);
        unsubscribeResolved();
        unsubscribeNavigate();
        window.removeEventListener('pagehide', onPageHide);
    };
}
