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

    // Handle standard cron macros
    switch (trimmed.toLowerCase()) {
        case '@yearly':
        case '@annually':
            return 365 * 24 * 60;
        case '@monthly':
            return 28 * 24 * 60;
        case '@weekly':
            return 7 * 24 * 60;
        case '@daily':
        case '@midnight':
            return 24 * 60;
        case '@hourly':
            return 60;
    }

    const parts = trimmed.split(/\s+/);
    let secField: string | undefined;
    let minField: string;
    let hourField: string;
    let domField: string;
    let monthField: string;
    let dowField: string;

    if (parts.length === 5) {
        [minField, hourField, domField, monthField, dowField] = parts;
    } else if (parts.length === 6) {
        [secField, minField, hourField, domField, monthField, dowField] = parts;
    } else {
        return undefined;
    }

    // If a 6-field cron runs multiple times per minute (e.g. `*/10 * * * * *`),
    // its interval is under 1 minute.
    if (secField !== undefined) {
        const secValues = expandCronField(secField, 0, 59);
        if (!secValues || secValues.length === 0) {
            return undefined;
        }
        if (secValues.length > 1) {
            return minGapCyclic(secValues, 60) / 60;
        }
    }

    const minutes = expandCronField(minField, 0, 59);
    const hours = expandCronField(hourField, 0, 23);
    const doms = expandCronField(domField, 1, 31);
    const months = expandCronField(monthField, 1, 12);
    const dows = expandCronField(dowField, 0, 7);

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

    const domWildcard = domField === '*' || domField === '?';
    const dowWildcard = dowField === '*' || dowField === '?';
    const monthWildcard = monthField === '*';

    // Once a day if neither day-of-month nor day-of-week is restricted
    if (domWildcard && dowWildcard && monthWildcard) {
        return 24 * 60;
    }

    // Compute minimum gap in days across restricted day fields
    let minDays = Number.POSITIVE_INFINITY;
    if (!dowWildcard) {
        const normalizedDows = Array.from(new Set(dows.map(d => (d === 7 ? 0 : d)))).sort((a, b) => a - b);
        minDays = Math.min(minDays, minGapCyclic(normalizedDows, 7));
    }
    if (!domWildcard) {
        minDays = Math.min(minDays, minGapCyclic(doms, 31));
    }
    if (!monthWildcard && domWildcard && dowWildcard) {
        minDays = 1;
    }
    if (!Number.isFinite(minDays)) {
        minDays = 24 * 60;
    }

    return minDays * 24 * 60;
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
            const expression =
                typeof rawSchedule === 'function' ? rawSchedule(CronTime) : rawSchedule;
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
        const stepSplit = part.split('/');
        if (stepSplit.length > 2) return undefined;
        const [rangePart, stepStr] = stepSplit;
        const step = stepStr !== undefined ? Number(stepStr) : 1;
        if (!Number.isInteger(step) || step <= 0) return undefined;

        if (rangePart === '*' || rangePart === '?') {
            for (const val of range(min, max, step)) result.add(val);
        } else if (rangePart.includes('-')) {
            const bounds = rangePart.split('-');
            if (bounds.length !== 2) return undefined;
            const start = Number(bounds[0]);
            const end = Number(bounds[1]);
            if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
                return undefined;
            }
            for (const val of range(start, end, step)) result.add(val);
        } else {
            const val = Number(rangePart);
            if (!Number.isInteger(val) || val < min || val > max) return undefined;
            if (stepStr !== undefined) {
                for (const v of range(val, max, step)) result.add(v);
            } else {
                result.add(val);
            }
        }
    }

    return Array.from(result).sort((a, b) => a - b);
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
