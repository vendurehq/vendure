import type { AnchorProp, AnchorSpec, FrameSample, ShiftEntry, Timeline } from './recorder.js';

/**
 * An intended change: anchors matching `anchor` may change `props` in frames
 * whose label matches `label`. A layout-shift entry whose sources all match
 * `node` (and, with `move`, whose rects pass it) is part of the change too, and
 * does not count in CLS.
 */
export interface AllowRule {
    anchor?: RegExp;
    props?: AnchorProp[];
    label?: RegExp;
    node?: RegExp;
    /** Checks a matched source's rect before and after, as `[x, y, width, height]`. */
    move?: (previous: number[], current: number[]) => boolean;
}

export interface Violation {
    frame: FrameSample;
    /** Time of the frame since the recorder started, in ms. */
    at: number;
    key: string;
    prop: AnchorProp;
    from: number;
    to: number;
    shifts: ShiftEntry[];
}

export interface Analysis {
    violations: Violation[];
    cls: number;
    clsEntries: ShiftEntry[];
}

const PROP_VERB: Record<AnchorProp, string> = {
    x: 'moved x',
    y: 'moved y',
    width: 'changed width',
    height: 'changed height',
};

/**
 * Every tracked anchor must keep the value it had in the first frame it
 * appeared in, in every frame, unless a rule allows the change. A change of
 * route (another page) starts over. An allowed change becomes the new value.
 */
export function analyze(timeline: Timeline, allow: AllowRule[] = []): Analysis {
    const specFor = specIndex(timeline.specs);
    const t0 = timeline.labels[0]?.t ?? timeline.frames[0]?.t ?? 0;
    const violations: Violation[] = [];
    const seen = new Set<string>();
    let baseline = new Map<string, number[]>();
    let path: string | undefined;
    let previousT = t0;

    for (const frame of timeline.frames) {
        if (frame.path !== path) {
            path = frame.path;
            baseline = new Map();
        }
        for (const [key, values] of Object.entries(frame.a)) {
            const before = baseline.get(key);
            baseline.set(key, values);
            if (!before) continue;
            const props = specFor(key)?.props ?? [];
            values.forEach((value, i) => {
                const prop = props[i];
                if (value === before[i] || !prop) return;
                if (allowed(allow, key, prop, frame.label)) return;
                const id = `${key}/${prop}`;
                if (seen.has(id)) return;
                seen.add(id);
                violations.push({
                    frame,
                    at: Math.round(frame.t - t0),
                    key,
                    prop,
                    from: before[i],
                    to: value,
                    shifts: timeline.shifts.filter(s => s.t > previousT - 1 && s.t <= frame.t + 1),
                });
            });
        }
        previousT = frame.t;
    }

    // Each source is allowed by a rule, or is a sub-pixel source of a sub-pixel entry.
    const excused = (s: ShiftEntry) =>
        s.sources.length > 0 &&
        s.sources.every(
            src =>
                (s.value < SUBPIXEL_SHIFT_VALUE && isSubpixelSource(src)) ||
                allow.some(
                    rule =>
                        rule.node?.test(src.node) &&
                        (!rule.move || rule.move(src.previous, src.current)) &&
                        (!rule.label || rule.label.test(s.label)),
                ),
        );
    const clsEntries = timeline.shifts.filter(s => !s.hadRecentInput && !excused(s) && !isSubpixelShift(s));
    const cls = clsEntries.reduce((sum, s) => sum + s.value, 0);
    return { violations, cls, clsEntries };
}

/** The largest horizontal move of a breadcrumb element that a web font swap explains, in px. */
const FONT_SWAP_MAX_MOVE = 24;

/**
 * The header breadcrumb redraws when the Inter web font arrives after the first paint
 * (`font-display: swap`): its text changes width, and the crumbs after it move sideways.
 * CI measured up to 22px on Linux (Global settings), whose fallback font is wider than
 * Inter. This rule excuses a source only when it is a breadcrumb element and it moves
 * sideways by at most 24px, with the same y, width and height. A height change, a larger
 * move or a move of anything outside the breadcrumb still fails.
 * Remove it when the metric-matched fallback font of OSS-1720
 * (https://linear.app/vendure/issue/OSS-1720) is installed.
 */
export const BREADCRUMB_FONT_SWAP: AllowRule[] = [
    {
        node: /\[data-slot="breadcrumb(-[\w-]+)?"\]/,
        move: ([x, y, width, height], [x2, y2, width2, height2]) =>
            Math.round(y) === Math.round(y2) &&
            Math.round(width) === Math.round(width2) &&
            Math.round(height) === Math.round(height2) &&
            Math.abs(x2 - x) <= FONT_SWAP_MAX_MOVE,
    },
];

/** The largest value of a layout-shift entry that can be a sub-pixel move. */
const SUBPIXEL_SHIFT_VALUE = 0.0001;

/**
 * A layout-shift entry that no person can see: its value is below 0.0001 and every
 * source keeps its rect after rounding to whole pixels (same x, y, width and height).
 * Chrome on the Linux CI runner reports such entries for sub-pixel moves that macOS
 * does not (an asset thumbnail on the Product page, for example). These specs exist
 * to catch shifts a person can see, so such an entry does not count. Any entry whose
 * rounded rect changes still counts, at any value. In an entry below 0.0001 that
 * also has visible moves, such a source needs no rule; the visible moves still do.
 */
export function isSubpixelShift(s: ShiftEntry): boolean {
    return s.value < SUBPIXEL_SHIFT_VALUE && s.sources.length > 0 && s.sources.every(isSubpixelSource);
}

/** A source with the same rect after rounding to whole pixels. */
function isSubpixelSource(src: ShiftEntry['sources'][number]): boolean {
    return src.previous.every((v, i) => Math.round(v) === Math.round(src.current[i]));
}

function allowed(rules: AllowRule[], key: string, prop: AnchorProp, label: string) {
    return rules.some(
        rule =>
            !!rule.anchor?.test(key) &&
            (!rule.props || rule.props.includes(prop)) &&
            (!rule.label || rule.label.test(label)),
    );
}

function specIndex(specs: AnchorSpec[]) {
    const byKey = new Map(specs.map(s => [s.key, s]));
    return (key: string) => byKey.get(key.split(':')[0]);
}

export function anchorName(specs: AnchorSpec[], key: string): string {
    const [base, ...rest] = key.split(':');
    const spec = specs.find(s => s.key === base);
    const display = spec?.display ?? base;
    const suffix = rest.join(':');
    if (!suffix) return display;
    if (spec?.firstAndLast) return `${suffix} ${display}`;
    return spec?.each === 'index' ? `${display} ${Number(suffix) + 1}` : `${display} '${suffix}'`;
}

export function when(label: string): string {
    if (label.startsWith('released: ')) return `when ${label.slice('released: '.length)} was released`;
    if (label.startsWith('held: ')) return `while ${label.slice('held: '.length)} was held`;
    return `during "${label}"`;
}

const px = (n: number) => `${Math.round(n * 100) / 100}`;

export function describeViolation(specs: AnchorSpec[], v: Violation, order?: string): string {
    const delta = v.to - v.from;
    return (
        `${anchorName(specs, v.key)} ${PROP_VERB[v.prop]} ${px(v.from)} → ${px(v.to)} ` +
        `(${delta > 0 ? '+' : ''}${px(delta)} px) ${when(v.frame.label)}` +
        (order === undefined ? '' : ` (order: [${order}])`)
    );
}

export function describeShift(s: ShiftEntry): string {
    const sources = s.sources
        .map(
            src =>
                `      ${src.node}: [${src.previous.join(', ')}] → [${src.current.join(', ')}] (x, y, width, height)`,
        )
        .join('\n');
    return `    layout-shift ${s.value.toFixed(4)} at ${Math.round(s.t)} ms ${when(s.label)}${
        s.hadRecentInput ? ' (after input, not counted in CLS)' : ''
    }\n${sources}`;
}

const MAX_SHIFTS = 6;
const MAX_SOURCES = 3;

function describeShifts(shifts: ShiftEntry[]): string[] {
    const lines = shifts.slice(0, MAX_SHIFTS).map(s => {
        const extra = s.sources.length > MAX_SOURCES ? { ...s, sources: s.sources.slice(0, MAX_SOURCES) } : s;
        const more = s.sources.length - MAX_SOURCES;
        return describeShift(extra) + (more > 0 ? `\n      … ${more} more sources` : '');
    });
    if (shifts.length > MAX_SHIFTS)
        lines.push(`    … ${shifts.length - MAX_SHIFTS} more layout-shift entries`);
    return lines;
}

/**
 * The failure report of one run, or undefined when it is clean. `order` names
 * the release order in the first line; the other lines leave it out.
 */
export function report(timeline: Timeline, analysis: Analysis, order: string): string | undefined {
    if (analysis.violations.length === 0 && analysis.cls === 0) return undefined;
    const lines: string[] = [];
    const [first, ...rest] = analysis.violations;
    if (first) {
        lines.push(`  ${describeViolation(timeline.specs, first, order)}`);
        lines.push(`    first bad frame: ${first.at} ms, state "${first.frame.label}"`);
        lines.push(...describeShifts(first.shifts));
        for (const v of rest) lines.push(`  ${describeViolation(timeline.specs, v)}`);
    }
    if (analysis.cls > 0) {
        lines.push(`  CLS ${analysis.cls.toFixed(4)} (expected 0)`);
        lines.push(...describeShifts(analysis.clsEntries));
    }
    return lines.join('\n');
}

/** A run's failure without its timings and order, to group runs that fail the same way. */
export function signature(timeline: Timeline, analysis: Analysis): string {
    return [
        ...analysis.violations.map(v => describeViolation(timeline.specs, v)),
        analysis.cls > 0 ? `CLS ${analysis.cls.toFixed(3)}` : '',
    ].join('\n');
}
