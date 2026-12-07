import CronTime from 'cron-time-generator';

import { ScheduledTaskIntervalBucket } from '../telemetry.types';

/**
 * Built-in Vendure scheduled task IDs shipped in defaultConfig.
 * Excluded when computing customer-defined task cadences so default tasks
 * (such as the 1-minute price-list-validity task) do not mask user schedules.
 */
export const DEFAULT_SCHEDULED_TASK_IDS = new Set([
    'clean-sessions',
    'clean-orphaned-settings-store',
    'price-list-validity',
    'clean-stock-reservations',
]);

/**
 * Estimates the minimum interval in minutes between consecutive executions
 * of a standard 5-field (or 6-field with seconds) cron expression.
 * Returns `undefined` if the expression cannot be parsed.
 */
export function estimateCronIntervalMinutes(expression: string): number | undefined {
    const trimmed = expression.trim();
    if (!trimmed) {
        return undefined;
    }
    const macroMinutes = CRON_MACRO_MINUTES[trimmed.toLowerCase()];
    if (macroMinutes !== undefined) {
        return macroMinutes;
    }
    const fields = splitCronFields(trimmed);
    if (!fields) {
        return undefined;
    }

    // If a 6-field cron runs multiple times per minute (e.g. `*/10 * * * * *`),
    // its interval is under 1 minute.
    if (fields.sec !== undefined) {
        const secValues = expandCronField(fields.sec, 0, 59);
        if (!secValues?.length) {
            return undefined;
        }
        if (secValues.length > 1) {
            return minGapCyclic(secValues, 60) / 60;
        }
    }

    const minutes = expandCronField(fields.min, 0, 59);
    const hours = expandCronField(fields.hour, 0, 23);
    const doms = expandCronField(fields.dom, 1, 31);
    const months = expandCronField(fields.month, 1, 12);
    const dows = expandCronField(fields.dow, 0, 7);

    if (!minutes?.length || !hours?.length || !doms?.length || !months?.length || !dows?.length) {
        return undefined;
    }

    // Multiple ticks within an hour
    if (minutes.length > 1) {
        return minGapCyclic(minutes, 60);
    }

    // Multiple ticks within a day
    if (hours.length > 1) {
        return minGapCyclic(hours, 24) * 60;
    }

    return estimateDayGap(fields, doms, dows) * 24 * 60;
}

const CRON_MACRO_MINUTES: Record<string, number> = {
    '@yearly': 365 * 24 * 60,
    '@annually': 365 * 24 * 60,
    '@monthly': 28 * 24 * 60,
    '@weekly': 7 * 24 * 60,
    '@daily': 24 * 60,
    '@midnight': 24 * 60,
    '@hourly': 60,
};

interface CronFields {
    sec?: string;
    min: string;
    hour: string;
    dom: string;
    month: string;
    dow: string;
}

function splitCronFields(expression: string): CronFields | undefined {
    const parts = expression.split(/\s+/);
    if (parts.length === 5) {
        const [min, hour, dom, month, dow] = parts;
        return { min, hour, dom, month, dow };
    }
    if (parts.length === 6) {
        const [sec, min, hour, dom, month, dow] = parts;
        return { sec, min, hour, dom, month, dow };
    }
    return undefined;
}

/**
 * Minimum gap in days between runs of a cron that fires at most once a day.
 */
function estimateDayGap(fields: CronFields, doms: number[], dows: number[]): number {
    const domWildcard = fields.dom === '*' || fields.dom === '?';
    const dowWildcard = fields.dow === '*' || fields.dow === '?';

    // Once a day if neither day field is restricted (a month restriction alone still runs daily)
    if (domWildcard && dowWildcard) {
        return 1;
    }

    let minDays = Number.POSITIVE_INFINITY;
    if (!dowWildcard) {
        const normalizedDows = Array.from(new Set(dows.map(d => (d === 7 ? 0 : d)))).sort((a, b) => a - b);
        minDays = Math.min(minDays, minGapCyclic(normalizedDows, 7));
    }
    if (!domWildcard) {
        minDays = Math.min(minDays, minGapCyclic(doms, 31));
    }
    return minDays;
}

/**
 * Maps a minimum interval in minutes to a ScheduledTaskIntervalBucket.
 */
export function toScheduledTaskIntervalBucket(minutes: number | undefined): ScheduledTaskIntervalBucket {
    if (minutes === undefined || !Number.isFinite(minutes) || minutes <= 0) {
        return 'none';
    }
    if (minutes < 5) return '<5m';
    if (minutes < 15) return '5-15m';
    if (minutes < 60) return '15-60m';
    if (minutes <= 24 * 60) return '1-24h';
    return '>24h';
}

/**
 * Inspects an array of ScheduledTask-like objects and returns the count of
 * customer-defined tasks and the shortest interval bucket among them.
 */
export function analyzeCustomScheduledTasks(
    tasks: ReadonlyArray<{
        id?: string;
        options?: { schedule?: string | ((cronTime: typeof CronTime) => string) };
        schedule?: string | ((cronTime: typeof CronTime) => string);
    }>,
): { customCount: number; minInterval: ScheduledTaskIntervalBucket } {
    let customCount = 0;
    let minMinutes: number | undefined;

    for (const task of tasks) {
        if (!task || (typeof task.id === 'string' && DEFAULT_SCHEDULED_TASK_IDS.has(task.id))) {
            continue;
        }
        customCount++;
        try {
            const rawSchedule = task.options?.schedule ?? task.schedule;
            const expression = typeof rawSchedule === 'function' ? rawSchedule(CronTime) : rawSchedule;
            if (typeof expression === 'string') {
                const interval = estimateCronIntervalMinutes(expression);
                if (interval !== undefined && (minMinutes === undefined || interval < minMinutes)) {
                    minMinutes = interval;
                }
            }
        } catch {
            // Skip tasks whose schedule function throws
        }
    }

    return {
        customCount,
        minInterval: customCount === 0 ? 'none' : toScheduledTaskIntervalBucket(minMinutes),
    };
}

function expandCronField(field: string, min: number, max: number): number[] | undefined {
    const cleaned = field.trim();
    if (!cleaned) return undefined;
    if (cleaned === '?' || cleaned === '*') {
        return range(min, max, 1);
    }

    const result = new Set<number>();
    for (const part of cleaned.split(',')) {
        const values = expandCronPart(part, min, max);
        if (!values) return undefined;
        for (const value of values) result.add(value);
    }

    return Array.from(result).sort((a, b) => a - b);
}

/**
 * Expands one comma-separated part of a cron field (`*`, `5`, `1-5`, `*\/15`, `5/10`, `1-30/5`).
 */
function expandCronPart(part: string, min: number, max: number): number[] | undefined {
    const stepSplit = part.split('/');
    if (stepSplit.length > 2) return undefined;
    const [rangePart, stepStr] = stepSplit;
    const step = stepStr === undefined ? 1 : Number(stepStr);
    if (!Number.isInteger(step) || step <= 0) return undefined;

    if (rangePart === '*' || rangePart === '?') {
        return range(min, max, step);
    }
    if (rangePart.includes('-')) {
        const bounds = parseCronRange(rangePart, min, max);
        return bounds ? range(bounds.start, bounds.end, step) : undefined;
    }
    const val = Number(rangePart);
    if (!Number.isInteger(val) || val < min || val > max) return undefined;
    return stepStr === undefined ? [val] : range(val, max, step);
}

function parseCronRange(
    rangePart: string,
    min: number,
    max: number,
): { start: number; end: number } | undefined {
    const bounds = rangePart.split('-');
    if (bounds.length !== 2) return undefined;
    const start = Number(bounds[0]);
    const end = Number(bounds[1]);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
        return undefined;
    }
    return { start, end };
}

function range(start: number, end: number, step: number): number[] {
    const out: number[] = [];
    for (let i = start; i <= end; i += step) {
        out.push(i);
    }
    return out;
}

function minGapCyclic(sortedValues: number[], cycle: number): number {
    if (sortedValues.length <= 1) {
        return cycle;
    }
    let minGap = cycle;
    for (let i = 1; i < sortedValues.length; i++) {
        minGap = Math.min(minGap, sortedValues[i] - sortedValues[i - 1]);
    }
    const wrapGap = cycle - sortedValues[sortedValues.length - 1] + sortedValues[0];
    return Math.min(minGap, wrapGap);
}
