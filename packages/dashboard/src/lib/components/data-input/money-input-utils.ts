/**
 * Formats a minor-units money value as a major-units string with exactly
 * `precision` decimal places, matching the server's `moneyStrategyPrecision`.
 */
export function formatMoneyInputValue(minorUnits: number | null | undefined, precision: number): string {
    return ((minorUnits ?? 0) / Math.pow(10, precision)).toFixed(precision);
}

/**
 * Returns the smallest major-units increment representable at `precision`.
 */
export function getMoneyInputStep(precision: number): number {
    return 1 / Math.pow(10, precision);
}

/**
 * Formats like {@link formatMoneyInputValue}, but no amount (`undefined` or `null`) formats as an
 * empty string instead of `NaN`.
 */
export function formatOptionalMoneyInputValue(
    minorUnits: number | null | undefined,
    precision: number,
): string {
    return minorUnits == null ? '' : formatMoneyInputValue(minorUnits, precision);
}
