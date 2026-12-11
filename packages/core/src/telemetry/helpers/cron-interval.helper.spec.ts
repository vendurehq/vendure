import { describe, expect, it } from 'vitest';

import {
    analyzeCustomScheduledTasks,
    estimateCronIntervalMinutes,
    toScheduledTaskIntervalBucket,
} from './cron-interval.helper';

describe('estimateCronIntervalMinutes()', () => {
    it('parses common 5-field cron expressions', () => {
        expect(estimateCronIntervalMinutes('* * * * *')).toBe(1);
        expect(estimateCronIntervalMinutes('*/5 * * * *')).toBe(5);
        expect(estimateCronIntervalMinutes('*/15 * * * *')).toBe(15);
        expect(estimateCronIntervalMinutes('0 * * * *')).toBe(60);
        expect(estimateCronIntervalMinutes('0 */6 * * *')).toBe(360);
        expect(estimateCronIntervalMinutes('0 2 * * *')).toBe(1440);
        expect(estimateCronIntervalMinutes('0 0 * * 0')).toBe(7 * 1440);
    });

    it('parses standard macros and 6-field expressions', () => {
        expect(estimateCronIntervalMinutes('@hourly')).toBe(60);
        expect(estimateCronIntervalMinutes('@daily')).toBe(1440);
        expect(estimateCronIntervalMinutes('@weekly')).toBe(7 * 1440);
        expect(estimateCronIntervalMinutes('*/30 * * * * *')).toBe(0.5);
    });

    it('returns undefined for invalid expressions', () => {
        expect(estimateCronIntervalMinutes('')).toBeUndefined();
        expect(estimateCronIntervalMinutes('not a cron')).toBeUndefined();
        expect(estimateCronIntervalMinutes('99 * * * *')).toBeUndefined();
    });
});

describe('toScheduledTaskIntervalBucket()', () => {
    it('maps minutes into expected buckets', () => {
        expect(toScheduledTaskIntervalBucket(undefined)).toBe('none');
        expect(toScheduledTaskIntervalBucket(1)).toBe('<5m');
        expect(toScheduledTaskIntervalBucket(5)).toBe('5-15m');
        expect(toScheduledTaskIntervalBucket(15)).toBe('15-60m');
        expect(toScheduledTaskIntervalBucket(60)).toBe('1-24h');
        expect(toScheduledTaskIntervalBucket(1440)).toBe('1-24h');
        expect(toScheduledTaskIntervalBucket(1441)).toBe('>24h');
    });
});

describe('analyzeCustomScheduledTasks()', () => {
    it('ignores built-in Vendure default tasks', () => {
        const result = analyzeCustomScheduledTasks([
            { id: 'clean-sessions', options: { schedule: '0 0 * * *' } },
            { id: 'price-list-validity', options: { schedule: '* * * * *' } },
            { id: 'clean-stock-reservations', options: { schedule: '0 * * * *' } },
            { id: 'clean-orphaned-settings-store', options: { schedule: '0 2 * * *' } },
        ]);

        expect(result).toEqual({ customCount: 0, minInterval: 'none' });
    });

    it('finds the shortest interval across custom tasks including CronTime functions', () => {
        const result = analyzeCustomScheduledTasks([
            { id: 'price-list-validity', options: { schedule: '* * * * *' } },
            { id: 'sync-erp', options: { schedule: '0 * * * *' } },
            { id: 'poll-inventory', options: { schedule: cron => cron.every(10).minutes() } },
        ]);

        expect(result).toEqual({ customCount: 2, minInterval: '5-15m' });
    });

    it('handles throwing schedule functions gracefully', () => {
        const result = analyzeCustomScheduledTasks([
            {
                id: 'broken-task',
                options: {
                    schedule: () => {
                        throw new Error('boom');
                    },
                },
            },
        ]);

        expect(result).toEqual({ customCount: 1, minInterval: 'none' });
    });
});
