import fs from 'node:fs';
import path from 'node:path';

import { PaymentVolumeBucket } from '../telemetry.types';

/**
 * Approximate value of one unit of each currency in EUR. The volume ranges are
 * at least 2x wide, so these rates only need to be roughly right and are not
 * updated on a schedule. Currencies missing from this table are left out of
 * the volume, never guessed.
 */
export const APPROXIMATE_EUR_RATES: Readonly<Record<string, number>> = {
    EUR: 1,
    USD: 0.88,
    GBP: 1.17,
    CHF: 1.07,
    SEK: 0.09,
    NOK: 0.085,
    DKK: 0.134,
    ISK: 0.007,
    PLN: 0.235,
    CZK: 0.04,
    HUF: 0.0025,
    RON: 0.2,
    BGN: 0.511,
    UAH: 0.021,
    TRY: 0.021,
    CAD: 0.64,
    MXN: 0.047,
    BRL: 0.16,
    CLP: 0.00092,
    COP: 0.00022,
    AUD: 0.57,
    NZD: 0.52,
    JPY: 0.006,
    CNY: 0.12,
    HKD: 0.11,
    SGD: 0.68,
    KRW: 0.00063,
    INR: 0.0102,
    THB: 0.026,
    MYR: 0.2,
    IDR: 0.000054,
    PHP: 0.015,
    AED: 0.24,
    SAR: 0.235,
    ILS: 0.25,
    ZAR: 0.049,
};

const ANNUALIZE_30_DAYS = 365 / 30;

/**
 * Lower bounds (EUR per year) of each volume range. One edge sits exactly at
 * €10M a year so the number of installations above that line can be counted.
 */
const VOLUME_BUCKETS: Array<{ min: number; bucket: PaymentVolumeBucket }> = [
    { min: 50_000_000, bucket: '50M+' },
    { min: 20_000_000, bucket: '20M-50M' },
    { min: 10_000_000, bucket: '10M-20M' },
    { min: 5_000_000, bucket: '5M-10M' },
    { min: 2_000_000, bucket: '2M-5M' },
    { min: 1_000_000, bucket: '1M-2M' },
    { min: 500_000, bucket: '500k-1M' },
    { min: 100_000, bucket: '100k-500k' },
];

export interface SettledVolumeRow {
    currencyCode: string;
    /** Sum of settled payment amounts in minor units of the money strategy */
    total: string | number;
}

/**
 * Converts 30-day settled payment totals per currency into an annualised EUR
 * range. Returns `undefined` when no row can be converted, so an installation
 * selling only in currencies missing from the rate table sends nothing.
 */
export function toAnnualizedVolumeBucket(
    rows: SettledVolumeRow[],
    moneyPrecision: number,
): PaymentVolumeBucket | undefined {
    if (rows.length === 0) {
        return '0';
    }
    const minorUnitFactor = 10 ** moneyPrecision;
    let eurTotal = 0;
    let convertedAny = false;
    for (const row of rows) {
        const rate = APPROXIMATE_EUR_RATES[String(row.currencyCode).toUpperCase()];
        const total = Number(row.total);
        if (rate === undefined || !Number.isFinite(total) || total < 0) {
            continue;
        }
        eurTotal += (total / minorUnitFactor) * rate;
        convertedAny = true;
    }
    if (!convertedAny) {
        return undefined;
    }
    return toPaymentVolumeBucket(eurTotal * ANNUALIZE_30_DAYS);
}

export function toPaymentVolumeBucket(eurPerYear: number): PaymentVolumeBucket {
    if (eurPerYear <= 0) {
        return '0';
    }
    return VOLUME_BUCKETS.find(({ min }) => eurPerYear >= min)?.bucket ?? '<100k';
}

/**
 * Opt-out for the payment volume range only, separate from
 * `VENDURE_DISABLE_TELEMETRY`.
 */
export function isPaymentVolumeTelemetryDisabled(): boolean {
    const value = process.env.VENDURE_TELEMETRY_DISABLE_PAYMENT_VOLUME?.toLowerCase();
    return value === 'true' || value === '1';
}

/**
 * Whether the project is linked to Vendure Console. Console attributes the
 * telemetry of a linked installation to a Console Project, so the payment
 * volume of a linked installation would no longer be anonymous.
 *
 * Checks for the committed Project Link Manifest (`.vendure/project.json`) that
 * `vendure console link` writes. A deployment that leaves `.vendure` out of the
 * build cannot be detected here, so the collection endpoint must also drop the
 * field for attributed installations.
 */
export function isConsoleLinkedProject(cwd: string = process.cwd()): boolean {
    try {
        return fs.existsSync(path.join(cwd, '.vendure', 'project.json'));
    } catch {
        return false;
    }
}
