/**
 * Read epochs for the live prices of a pricing working copy (RFC OSS-1571, 6.2). No imports, so
 * that the strategy and the working copy can both use it without an import cycle.
 */
export interface PriceReadState {
    /** Set while the part inputs of the order can't change. */
    epoch: number | undefined;
}

const states = new WeakMap<object, PriceReadState>();
let readEpochs = 0;

/** The read state of an order, shared with the live prices of its parts. */
export function priceReadState(order: object): PriceReadState {
    let state = states.get(order);
    if (!state) {
        state = { epoch: undefined };
        states.set(order, state);
    }
    return state;
}

/**
 * @description
 * Runs `read`, which must not change any pricing input of the order's parts (such as an
 * `OrderTaxCalculationStrategy.calculateOrderTotals` call), so that each part checks its inputs
 * once instead of on every field it reads.
 */
export function readWithFrozenPriceInputs<T>(order: object, read: () => T): T {
    const state = priceReadState(order);
    const previous = state.epoch;
    state.epoch = ++readEpochs;
    try {
        return read();
    } finally {
        state.epoch = previous;
    }
}
