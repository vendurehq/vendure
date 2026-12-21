import { isClassInstance, isObject } from '@vendure/common/lib/shared-utils';

import { CORE_STARTUP_ERROR_CODES } from '../common/error/core-startup-error-codes';
import { VendureStartupError } from '../common/error/vendure-startup-error';

import { Logger } from './logger/vendure-logger';
import { getBaseStrategy } from './strategy-layer/compose-strategy';
import { getStrategyChain } from './strategy-layer/strategy-chain';
import { RuntimeVendureConfig } from './vendure-config';

/**
 * Returns the entries of each list option of the config, such as `orderOptions.activeOrderStrategy`
 * or `paymentOptions.paymentMethodHandlers`, by its path. Only the entries that are class instances
 * are returned: a plugin adds strategies, handlers and interceptors as instances, and the other
 * arrays of the config (custom fields, file types, middleware) are not lists of strategies.
 *
 * The result is a copy, so it shows the list as it was when this function ran.
 */
export function findListOptionEntries(config: RuntimeVendureConfig): Map<string, object[]> {
    const result = new Map<string, object[]>();
    for (const [optionsKey, options] of Object.entries(config)) {
        if (optionsKey === 'customFields' || !isObject(options) || isClassInstance(options)) {
            continue;
        }
        for (const [key, value] of Object.entries(options as Record<string, unknown>)) {
            if (Array.isArray(value)) {
                result.set(
                    `${optionsKey}.${key}`,
                    value.filter((entry): entry is object => isClassInstance(entry)),
                );
            }
        }
    }
    return result;
}

/**
 * Compares the list options before and after the `configuration` function of a plugin, and logs a
 * warning for each entry that the plugin dropped, for example by assigning a new array without the
 * existing entries. An entry that the plugin wrapped with a strategy layer, or whose base strategy it
 * changed with `replaceBase()`, counts as kept.
 */
export function warnOnDroppedListEntries(
    before: Map<string, object[]>,
    after: Map<string, object[]>,
    pluginName: string,
) {
    for (const [path, oldEntries] of before) {
        const newEntries = after.get(path) ?? [];
        const dropped = oldEntries.filter(
            entry => !newEntries.some(newEntry => isSameEntry(entry, newEntry)),
        );
        if (dropped.length) {
            Logger.warn(
                `The plugin "${pluginName}" replaced "${path}" and dropped ${dropped.map(getEntryName).join(', ')}. ` +
                    'To add an entry, assign a new array that contains the existing entries.',
            );
        }
    }
}

/**
 * Throws a {@link VendureStartupError} when `orderOptions.activeOrderStrategy` is not a flat array
 * of strategies, as with a single strategy, or an array that contains the list of another config
 * (`[config.orderOptions.activeOrderStrategy, new MyStrategy()]`). Without this check the config
 * fails later, where the list is read, with an error that does not name the option.
 *
 * @param pluginName The plugin whose `configuration` function set the value, if known.
 */
export function assertActiveOrderStrategyList(config: RuntimeVendureConfig, pluginName?: string) {
    const value: unknown = config.orderOptions?.activeOrderStrategy;
    if (value === undefined || (Array.isArray(value) && value.every(isActiveOrderStrategy))) {
        return;
    }
    const source = pluginName ? `The plugin "${pluginName}"` : 'The config';
    const problem = !Array.isArray(value)
        ? 'to a single value, not an array'
        : 'to an array that contains an entry which is not a strategy, such as a nested array';
    throw new VendureStartupError({
        code: CORE_STARTUP_ERROR_CODES.invalidActiveOrderStrategy,
        message: `${source} sets orderOptions.activeOrderStrategy ${problem}. The option takes an array of ActiveOrderStrategy instances.`,
        fix: [
            { description: 'Wrap a single strategy in an array: activeOrderStrategy: [new MyStrategy()]' },
            {
                description:
                    'To add a strategy in a plugin, spread the existing list: [new MyStrategy(), ...config.orderOptions.activeOrderStrategy]',
            },
            { description: 'Run "npx vendure codemod config-options" to rewrite the config' },
        ],
    });
}

/**
 * An entry is the same when it has the same base strategy, or when it is a chain with every layer of
 * the old chain, as `replaceBase()` returns.
 */
function isSameEntry(oldEntry: object, newEntry: object): boolean {
    if (getBaseStrategy(oldEntry) === getBaseStrategy(newEntry)) {
        return true;
    }
    const oldLayers = getStrategyChain(oldEntry)?.entries ?? [];
    const newLayers = getStrategyChain(newEntry)?.entries ?? [];
    return oldLayers.length > 0 && oldLayers.every(old => newLayers.some(e => e.layer === old.layer));
}

function isActiveOrderStrategy(entry: unknown): boolean {
    return (
        isObject(entry) &&
        typeof (entry as { determineActiveOrder?: unknown }).determineActiveOrder === 'function'
    );
}

function getEntryName(entry: object): string {
    const base = getBaseStrategy(entry) as { code?: unknown; name?: unknown };
    if (typeof base.code === 'string') {
        return base.code;
    }
    const className = base.constructor?.name;
    if (className && className !== 'Object') {
        return className;
    }
    return typeof base.name === 'string' ? base.name : 'an entry';
}
