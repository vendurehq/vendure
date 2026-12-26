import type { NavigationRecord, NavigationRequest, PageState } from './navigation-probe.js';
import type { Timeline } from './recorder.js';

/** The numbers of one step of one sample. */
export interface StepMetrics {
    /** From the input to the first frame that shows the expected record with a usable control. */
    readyMs: number;
    /** From the input to the first frame with the expected rows, before the server confirmed them. */
    rowsMs: number;
    /** Admin API requests until the page was quiet, and those that started before it was ready. */
    requests: number;
    requestsBeforeReady: number;
    /** The most requests that ran one after the other. */
    serialRequests: number;
    fullPageFrames: number;
    sectionFrames: number;
    /** Frames in which the list was busy: it waited for an answer, with or without rows. */
    busyFrames: number;
    /** Frames with fewer rows than both the first and the last frame. */
    missingRowFrames: number;
    /** The largest move of the sidebar, top bar, search field or first nav item, in px. */
    shellMovePx: number;
    /** The largest move of the table's toolbar, header or body top on one page, in px. */
    tableMovePx: number;
    operations: string[];
}

export interface StepResult {
    step: string;
    metrics: StepMetrics;
    before: PageState;
    record: NavigationRecord;
    timeline: Timeline;
}

/** The length of the longest chain in which each request starts after the one before it ended. */
export function longestChain(requests: Array<Pick<NavigationRequest, 'start' | 'end'>>): number {
    const chain: number[] = [];
    const sorted = [...requests].sort((a, b) => a.start - b.start);
    sorted.forEach((request, i) => {
        chain[i] =
            1 + Math.max(0, ...sorted.slice(0, i).map((r, j) => (r.end <= request.start ? chain[j] : 0)));
    });
    return Math.max(0, ...chain);
}

const SHELL = /^(sidebar|topbar|search|nav)$/;
const TABLE = /^(toolbar|header:.*|body)$/;

/** The columns, which tell one table from another. */
const columns = (frame: Timeline['frames'][number]) =>
    Object.keys(frame.a)
        .filter(key => key.startsWith('header:'))
        .join();

/**
 * The largest change of x or y of the matching anchors from `origin` on. With `perPath`, a new path
 * starts over once the table of the page before it is gone: the router changes the path first.
 */
function largestMove(timeline: Timeline, origin: number, anchor: RegExp, perPath: boolean): number {
    const props = new Map(timeline.specs.map(s => [s.key, s.props]));
    const first = new Map<string, number[]>();
    let path: string | undefined;
    let shown = '';
    let old: string | undefined;
    let largest = 0;
    for (const frame of timeline.frames) {
        if (perPath) {
            if (path !== undefined && frame.path !== path) {
                first.clear();
                old = shown;
            }
            path = frame.path;
            shown = columns(frame);
            if (old && shown === old) continue;
            old = undefined;
        }
        for (const [key, values] of Object.entries(frame.a)) {
            if (!anchor.test(key)) continue;
            const base = first.get(key);
            // Until the input, the latest frame is the position to compare with
            if (!base || frame.t < origin) {
                first.set(key, values);
                continue;
            }
            props.get(key.split(':')[0])?.forEach((prop, i) => {
                if (prop === 'x' || prop === 'y') largest = Math.max(largest, Math.abs(values[i] - base[i]));
            });
        }
    }
    return Math.round(largest * 100) / 100;
}

export function stepMetrics(record: NavigationRecord, timeline: Timeline): StepMetrics {
    const { frames, requests } = record;
    const ready = frames.find(f => f.ready);
    if (!ready) throw new Error('The step has no ready frame');
    const floor = Math.min(frames[0].rowCount, frames[frames.length - 1].rowCount);
    const count = (test: (f: (typeof frames)[number]) => boolean) => frames.filter(test).length;
    return {
        readyMs: ready.t,
        rowsMs: frames.find(f => f.rowsInPlace)?.t ?? ready.t,
        requests: requests.length,
        requestsBeforeReady: requests.filter(r => r.start < ready.t).length,
        serialRequests: longestChain(requests),
        fullPageFrames: count(f => f.fullPage),
        sectionFrames: count(f => f.section > 0),
        busyFrames: count(f => f.busy),
        missingRowFrames: count(f => f.rowCount < floor),
        shellMovePx: largestMove(timeline, record.origin, SHELL, false),
        tableMovePx: largestMove(timeline, record.origin, TABLE, true),
        operations: requests.map(r => r.name),
    };
}

/** The nearest-rank percentile. */
export function percentile(values: number[], p: number): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

const range = (values: number[]) => {
    const [min, median, max] = [Math.min(...values), percentile(values, 50), Math.max(...values)];
    return min === max ? `${min}` : `${median} (${min}–${max})`;
};

/** One table row per condition and step. A column with several values shows the median and the range. */
export function summaryTable(
    rows: Array<{ condition: string; step: string; metrics: StepMetrics[] }>,
): string {
    const lines = [
        '| Condition | Step | n | p50 ms | p95 ms | Rows p50 ms | Requests | Serial | Full-page frames | Section frames | Busy frames | Missing-row frames | Shell px | Table px |',
        '| --- | --- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |',
    ];
    for (const { condition, step, metrics } of rows) {
        const of = (key: Exclude<keyof StepMetrics, 'operations'>) => metrics.map(m => m[key]);
        const cells = [
            condition,
            step,
            metrics.length,
            Math.round(percentile(of('readyMs'), 50)),
            Math.round(percentile(of('readyMs'), 95)),
            Math.round(percentile(of('rowsMs'), 50)),
            range(of('requests')),
            range(of('serialRequests')),
            range(of('fullPageFrames')),
            range(of('sectionFrames')),
            range(of('busyFrames')),
            range(of('missingRowFrames')),
            range(of('shellMovePx')),
            range(of('tableMovePx')),
        ];
        lines.push(`| ${cells.join(' | ')} |`);
    }
    return lines.join('\n') + '\n';
}
