import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
    isConsoleLinkedProject,
    isPaymentVolumeTelemetryDisabled,
    toAnnualizedVolumeBucket,
    toPaymentVolumeBucket,
} from './payment-volume.helper';

describe('toPaymentVolumeBucket', () => {
    it.each([
        [0, '0'],
        [50_000, '<100k'],
        [100_000, '100k-500k'],
        [999_999, '500k-1M'],
        [1_000_000, '1M-2M'],
        [9_999_999, '5M-10M'],
        [10_000_000, '10M-20M'],
        [49_999_999, '20M-50M'],
        [80_000_000, '50M+'],
    ])('maps €%d a year to %s', (eurPerYear, bucket) => {
        expect(toPaymentVolumeBucket(eurPerYear)).toBe(bucket);
    });
});

describe('toAnnualizedVolumeBucket', () => {
    it('returns "0" when there were no settled payments', () => {
        expect(toAnnualizedVolumeBucket([], 2)).toBe('0');
    });

    it('annualises 30 days of EUR minor units', () => {
        // €700k in 30 days is about €8.5M a year
        expect(toAnnualizedVolumeBucket([{ currencyCode: 'EUR', total: '70000000' }], 2)).toBe('5M-10M');
        // €900k in 30 days is about €11M a year
        expect(toAnnualizedVolumeBucket([{ currencyCode: 'EUR', total: 90_000_000 }], 2)).toBe('10M-20M');
    });

    it('converts and adds up several currencies', () => {
        const bucket = toAnnualizedVolumeBucket(
            [
                { currencyCode: 'EUR', total: '5000000' },
                { currencyCode: 'USD', total: '5000000' },
            ],
            2,
        );
        // (€50k + ~€44k) * 365 / 30 is about €1.1M a year
        expect(bucket).toBe('1M-2M');
    });

    it('uses the money strategy precision', () => {
        expect(toAnnualizedVolumeBucket([{ currencyCode: 'EUR', total: '50000000' }], 4)).toBe('<100k');
    });

    it('skips currencies missing from the rate table', () => {
        expect(
            toAnnualizedVolumeBucket(
                [
                    { currencyCode: 'EUR', total: '1000000' },
                    { currencyCode: 'XXX', total: '999999999999' },
                ],
                2,
            ),
        ).toBe('100k-500k');
    });

    it('returns undefined when no currency can be converted', () => {
        expect(toAnnualizedVolumeBucket([{ currencyCode: 'XXX', total: '1000' }], 2)).toBeUndefined();
    });
});

describe('isPaymentVolumeTelemetryDisabled', () => {
    afterEach(() => {
        delete process.env.VENDURE_TELEMETRY_DISABLE_PAYMENT_VOLUME;
    });

    it.each([
        ['true', true],
        ['1', true],
        ['TRUE', true],
        ['false', false],
        [undefined, false],
    ])('returns %s → %s', (value, expected) => {
        if (value !== undefined) {
            process.env.VENDURE_TELEMETRY_DISABLE_PAYMENT_VOLUME = value;
        }
        expect(isPaymentVolumeTelemetryDisabled()).toBe(expected);
    });
});

describe('isConsoleLinkedProject', () => {
    it('detects the Project Link Manifest', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-telemetry-'));
        try {
            expect(isConsoleLinkedProject(dir)).toBe(false);
            fs.mkdirSync(path.join(dir, '.vendure'));
            fs.writeFileSync(path.join(dir, '.vendure', 'project.json'), '{}');
            expect(isConsoleLinkedProject(dir)).toBe(true);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
