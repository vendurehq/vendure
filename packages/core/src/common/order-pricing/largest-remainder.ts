/**
 * @description
 * Rounds each of the `exact` values down, then gives the units that are left to the values with
 * the largest remainders, earlier values first on a tie, so that the results add up to `target`.
 * Works for negative values, and for a `target` below the sum of the rounded-down values, which
 * takes units from the smallest remainders. Every split of an amount into integer parts in order
 * pricing uses it, so that the parts add up in the same way everywhere.
 */
export function largestRemainder(exact: number[], target: number): number[] {
    const floors = exact.map(value => Math.floor(value + 1e-9));
    let remaining = target - floors.reduce((total, value) => total + value, 0);
    const order = exact
        .map((value, i) => ({ i, remainder: value - floors[i] }))
        .sort(
            (a, b) => (remaining >= 0 ? b.remainder - a.remainder : a.remainder - b.remainder) || a.i - b.i,
        );
    const result = [...floors];
    let k = 0;
    while (remaining !== 0 && order.length) {
        const { i } = order[k % order.length];
        result[i] += remaining > 0 ? 1 : -1;
        remaining += remaining > 0 ? -1 : 1;
        k++;
    }
    return result;
}

/**
 * @description
 * "Prorate" means "to divide, distribute, or calculate proportionately."
 *
 * Splits the integer `amount` into parts in proportion to the `weights`, which add up to the
 * `amount`, with `largestRemainder()`. When all the weights are 0, the parts are equal. An Order
 * discount is split over the OrderLines in this way.
 */
export function prorate(weights: number[], amount: number): number[] {
    const totalWeight = weights.reduce((total, weight) => total + weight, 0);
    return largestRemainder(
        weights.map(weight =>
            totalWeight === 0 ? amount / weights.length : amount * (weight / totalWeight),
        ),
        amount,
    );
}
