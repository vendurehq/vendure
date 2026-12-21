import { roundMoney } from '../round-money';

/**
 * The part of `value` that `units` of `quantity` units carry, rounded with the
 * {@link MoneyStrategy}. No units carry nothing, and all of them carry the whole value. The parts
 * of a sequence of units are differences of these running values, so they add up to the value.
 * Cancellations scale the stored values of a line with it, and refunds take the value of the
 * units they refund with it, so that a refund of cancelled units is what the cancellation removed.
 * The result is exact while `value` × `units` is below `Number.MAX_SAFE_INTEGER`.
 */
export function scaleToUnits(value: number, units: number, quantity: number): number {
    if (units <= 0 || quantity <= 0) {
        return 0;
    }
    if (units >= quantity) {
        return value;
    }
    return roundMoney((value * units) / quantity);
}
