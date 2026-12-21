import { roundMoney } from '../../../../common/round-money';

/**
 * The part of `value` that `units` of `quantity` units carry, rounded with the
 * {@link MoneyStrategy}. No units carry nothing, and all of them carry the whole value. The parts
 * of a sequence of units are differences of these running values, so they add up to the value.
 * Cancellations scale the stored values of a line with it, and refunds take the value of the
 * units they refund with it, so that a refund of cancelled units is what the cancellation removed.
 */
export function scaleToUnits(value: number, units: number, quantity: number): number {
    if (units <= 0 || quantity <= 0) {
        return 0;
    }
    if (units >= quantity) {
        return value;
    }
    if (Number.isInteger(value) && !Number.isSafeInteger(value * units)) {
        return scaleLargeToUnits(value, units, quantity);
    }
    return roundMoney((value * units) / quantity);
}

/**
 * `value` × `units` is beyond the integers a number holds exactly, so the quotient is taken in
 * BigInt. Only the part below an even integer is rounded, which is a small number that a float
 * holds exactly. A MoneyStrategy rounds `n + x` to `n` plus the rounding of `x` for an even
 * integer `n`, as half-up, half-even, floor and ceiling rounding all do.
 */
function scaleLargeToUnits(value: number, units: number, quantity: number): number {
    const product = BigInt(value) * BigInt(units);
    const divisor = BigInt(quantity);
    const quotient = product / divisor;
    // Both have the sign of the product, as BigInt division truncates towards 0
    const odd = quotient % BigInt(2);
    const remainder = product % divisor;
    return Number(quotient - odd) + roundMoney(Number(odd) + Number(remainder) / quantity);
}
