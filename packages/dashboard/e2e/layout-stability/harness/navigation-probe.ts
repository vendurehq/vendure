/**
 * The in-page probe of the navigation baseline. Installed with `addInitScript`, after the layout
 * recorder of `recorder.ts`. It reads every animation frame from the user's input until the page is
 * quiet, and every Admin API request in the same clock. Requests are delayed in the page, not in the
 * test process, so the measurement has no round trip of its own.
 *
 * This file is serialised into the page: the function must not close over anything from the test
 * process.
 */

/** What must be on screen for a step to count as ready. Every given part must hold in one frame. */
export interface Expected {
    /** The path of the page, so that the previous page cannot satisfy the rest. */
    path: string;
    /** Runs of row ids that must follow each other in the table. */
    rows?: string[][];
    /** Rows that must be in the table, at any place. */
    present?: string[];
    /** Rows that must not be in the table. */
    absent?: string[];
    /** A page heading with this text, and a text field with it as its value. */
    record?: string;
    /** The control the user needs next. It must be visible and not disabled. */
    control: string;
    /** Text of a toast that was not there before the input. */
    toast?: string;
}

export type StartOn = 'document' | 'click' | 'space' | 'back';

export interface NavigationFrame {
    /** Time since the input, in ms. */
    t: number;
    /** A route skeleton or the boot screen replaces the page. */
    fullPage: boolean;
    /** Skeleton elements inside a page that is drawn. */
    section: number;
    /** The rows of the table are of an earlier answer, or none: a query of the list runs. */
    busy: boolean;
    ready: boolean;
    /** The rows of `expected` are in place, whatever the toast says. */
    rowsInPlace: boolean;
    /** Number of rows in the table. */
    rowCount: number;
}

export interface NavigationRequest {
    name: string;
    /** Times since the input, in ms. `end` is when the page got the answer, after the delay. */
    start: number;
    end: number;
    /** The server's part, without the delay. */
    server: number;
    skip?: number;
    parentId?: string;
    failed: boolean;
    language: string | null;
    /** The scope headers: Store, Seller and Market. Never the session token. */
    scope: Record<string, string>;
}

export interface PageState {
    url: string;
    scrollTop: number;
    /** The row that holds the focus, else the focused element. */
    focus: string;
    rows: string[];
}

export interface NavigationRecord {
    /** The input on the clock of the page, which the layout timeline uses too. */
    origin: number;
    frames: NavigationFrame[];
    requests: NavigationRequest[];
    end: PageState;
}

export interface NavigationProbe {
    arm(expected: Expected, startOn: StartOn): void;
    /** Goes back in the history. The step starts here. */
    back(): void;
    /** Resolves when the step was ready and the page has been quiet since. */
    done(timeoutMs: number): Promise<NavigationRecord>;
    state(): PageState;
    /** Answers the next request of this operation with an error. The server never sees it. */
    rejectNext(operation: string): void;
}

export interface ProbeConfig {
    delayMs: number;
    /** The page counts as quiet after this time without a request. */
    quietMs: number;
    scopeHeaders: string[];
    /** Armed at the start of the first document, for a step that loads it. */
    initial?: Expected;
}

declare global {
    interface Window {
        __navigation?: NavigationProbe;
    }
}

export function installNavigationProbe(config: ProbeConfig) {
    const round = (n: number) => Math.round(n * 10) / 10;
    let expected: Expected | undefined;
    let startOn: StartOn = 'document';
    let origin: number | undefined;
    let frames: Array<NavigationFrame & { at: number }> = [];
    let requests: Array<NavigationRequest & { from: number; to: number; serverMs: number }> = [];
    let rejected: string | undefined;
    let armId = 0;
    let oldToasts = new Set<Element>();
    let lastActivity = 0;
    let pending = 0;

    const realFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (!url.pathname.endsWith('/admin-api') || typeof init?.body !== 'string') {
            return realFetch(input, init);
        }
        const body = JSON.parse(init.body) as { query?: string; variables?: any };
        const name = /\b(?:query|mutation)\s+(\w+)/.exec(body.query ?? '')?.[1] ?? '(anonymous)';
        const headers = new Headers(init.headers);
        const options = body.variables?.options;
        const request = {
            name,
            start: 0,
            end: Infinity,
            server: 0,
            skip: options?.skip,
            parentId: options?.filter?.parentId?.eq,
            failed: false,
            language: url.searchParams.get('languageCode'),
            scope: Object.fromEntries(
                config.scopeHeaders.flatMap(key => {
                    const value = headers.get(key);
                    return value ? [[key, value]] : [];
                }),
            ),
            from: performance.now(),
            to: Infinity,
            serverMs: 0,
        };
        requests.push(request);
        pending++;
        lastActivity = request.from;
        try {
            let response: Response;
            if (rejected === name) {
                rejected = undefined;
                request.failed = true;
                response = new Response(
                    JSON.stringify({
                        data: null,
                        errors: [{ message: 'Rejected by the navigation baseline' }],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                );
            } else {
                response = await realFetch(input, init);
                // The whole answer, so that the delay starts when the page could have used it
                const text = await response.text();
                response = new Response(text, { status: response.status, headers: response.headers });
            }
            request.serverMs = performance.now() - request.from;
            if (config.delayMs) await new Promise(resolve => setTimeout(resolve, config.delayMs));
            return response;
        } finally {
            request.to = performance.now();
            lastActivity = request.to;
            pending--;
        }
    };

    const visible = (el: Element | null): el is Element =>
        !!el &&
        el.getClientRects().length > 0 &&
        el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const usable = (el: Element | null) =>
        visible(el) && !el.matches(':disabled, [aria-disabled="true"]') && !el.closest('[inert]');

    const rowId = (row: Element) => {
        const href = row.querySelector('[data-slot="data-table-row-link"]')?.getAttribute('href');
        if (href) return href.split('?')[0].split('/').pop() ?? '';
        const button = row.querySelector('button')?.textContent?.trim();
        return button ? `(${button})` : '';
    };
    const rowElements = () =>
        Array.from(document.querySelectorAll('[data-slot="data-table"] tbody > tr')).filter(rowId);
    const toasts = () => Array.from(document.querySelectorAll('[data-sonner-toast]'));

    const rowsMatch = (ids: string[]) =>
        (expected?.rows ?? []).every(run => {
            const first = ids.indexOf(run[0]);
            return first !== -1 && run.every((id, i) => ids[first + i] === id);
        }) &&
        (expected?.present ?? []).every(id => ids.includes(id)) &&
        (expected?.absent ?? []).every(id => !ids.includes(id));

    const readFrame = () => {
        const rows = rowElements();
        const ids = rows.map(rowId);
        const onPath = location.pathname === expected?.path;
        const rowsInPlace = onPath && rowsMatch(ids);
        const named = new Set([...(expected?.rows ?? []).flat(), ...(expected?.present ?? [])]);
        const recordShown =
            !expected?.record ||
            (Array.from(document.querySelectorAll('[data-testid="page-heading"]')).some(
                el => visible(el) && el.textContent?.trim() === expected?.record,
            ) &&
                Array.from(document.querySelectorAll<HTMLInputElement>('main input')).some(
                    el => usable(el) && !el.readOnly && el.value === expected?.record,
                ));
        const splash = document.getElementById('boot-splash');
        const main = document.querySelector('main[data-slot="app-shell-main"]');
        // The skeletons of a route (route-pending.tsx). Other values mark a part of a drawn page.
        const routeSkeleton = '[data-skeleton="list"], [data-skeleton="detail"]';
        return {
            fullPage: visible(splash) || !main || visible(document.querySelector(routeSkeleton)),
            section: Array.from(
                main?.querySelectorAll(
                    '[data-slot="skeleton"], [data-slot$="skeleton-line"], [data-skeleton]',
                ) ?? [],
            ).filter(el => !el.closest(routeSkeleton) && el.getClientRects().length > 0).length,
            busy: main?.querySelector('tbody[aria-busy="true"]') != null,
            rowsInPlace,
            rowCount: rows.length,
            ready:
                rowsInPlace &&
                recordShown &&
                rows.every((row, i) => !named.has(ids[i]) || visible(row)) &&
                usable(document.querySelector(expected?.control ?? '')) &&
                (!expected?.toast ||
                    toasts().some(
                        el =>
                            !oldToasts.has(el) &&
                            visible(el) &&
                            el.textContent?.includes(expected?.toast ?? ''),
                    )),
        };
    };

    const start = (at: number) => {
        origin ??= at;
        lastActivity = Math.max(lastActivity, at);
    };
    // Capture on the window: before the app handles the input. `timeStamp` is the time of the input.
    addEventListener('click', e => expected && startOn === 'click' && start(e.timeStamp), true);
    addEventListener(
        'keydown',
        e => expected && startOn === 'space' && e.code === 'Space' && start(e.timeStamp),
        true,
    );

    const focused = () => {
        const active = document.activeElement as HTMLElement | null;
        if (!active || active === document.body) return 'none';
        const row = active.closest('tbody > tr');
        const place = row ? `row ${rowId(row)}` : active.tagName.toLowerCase();
        return `${place}: ${active.getAttribute('aria-label') ?? active.dataset.slot ?? ''}`;
    };

    const state = (): PageState => {
        return {
            url: location.pathname + location.search,
            scrollTop: Math.round(document.querySelector('main[data-slot="app-shell-main"]')?.scrollTop ?? 0),
            focus: focused(),
            rows: rowElements().map(rowId),
        };
    };

    const record = (): NavigationRecord => {
        const zero = origin ?? 0;
        return {
            origin: zero,
            frames: frames.filter(f => f.at >= zero).map(({ at, ...f }) => ({ ...f, t: round(at - zero) })),
            requests: requests
                .filter(r => r.from >= zero)
                .map(({ from, to, serverMs, ...r }) => ({
                    ...r,
                    start: round(from - zero),
                    end: round(to - zero),
                    server: round(serverMs),
                })),
            end: state(),
        };
    };

    const probe: NavigationProbe = {
        arm(next, on) {
            expected = next;
            startOn = on;
            origin = on === 'document' ? 0 : undefined;
            frames = [];
            requests = requests.filter(r => r.to === Infinity);
            oldToasts = new Set(toasts());
            const id = ++armId;
            const tick = () => {
                if (id !== armId) return;
                frames.push({ t: 0, at: performance.now(), ...readFrame() });
                requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
        },
        back() {
            start(performance.now());
            history.back();
        },
        async done(timeoutMs) {
            const until = performance.now() + timeoutMs;
            while (performance.now() < until) {
                await new Promise(resolve => requestAnimationFrame(resolve));
                const last = frames.at(-1);
                if (
                    origin !== undefined &&
                    last?.ready &&
                    last.at >= origin &&
                    pending === 0 &&
                    performance.now() - lastActivity > config.quietMs
                ) {
                    armId++;
                    return record();
                }
            }
            throw new Error(
                `Not ready after ${timeoutMs} ms: ${JSON.stringify({ expected, state: state(), last: frames.at(-1) })}`,
            );
        },
        state,
        rejectNext(operation) {
            rejected = operation;
        },
    };
    window.__navigation = probe;
    if (config.initial) {
        window.__layout?.start('document start', true);
        probe.arm(config.initial, 'document');
    }
}
