import { isClassInstance, isObject } from '@vendure/common/lib/shared-utils';

import { Logger } from '../logger/vendure-logger';
import { RuntimeVendureConfig } from '../vendure-config';

import { getStrategyChain, StrategyChain } from './strategy-chain';
import {
    getListEntryClass,
    getListEntryPriority,
    getRemovedListEntryClasses,
    hasListEntryPriority,
    RemovedStrategyListEntry,
    sortStrategyList,
    toArray,
    withRemovalsOf,
} from './strategy-list-entries';

/**
 * How deep `findStrategyChains()` looks into the config. A strategy option such as
 * `authOptions.customerImpersonation.impersonationStrategy`, or an entry of a list of strategies,
 * is three levels deep.
 */
const MAX_STRATEGY_DEPTH = 5;

/**
 * Returns each composed strategy in the config, by its path, e.g.
 * `orderOptions.orderItemPriceCalculationStrategy`. It looks into the plain objects and the arrays
 * of the config, not into class instances. A strategy in an array is named by the class of its base
 * strategy, e.g. `authOptions.shopAuthenticationStrategy[NativeAuthenticationStrategy]`, so the
 * path stays the same when a plugin adds an entry before it.
 */
export function findStrategyChains(config: RuntimeVendureConfig): Map<string, StrategyChain> {
    const result = new Map<string, StrategyChain>();
    const visited = new Set<object>();
    const visit = (path: string, value: unknown, depth: number) => {
        const chain = getStrategyChain(value);
        if (chain) {
            result.set(path, chain);
            return;
        }
        if (
            depth >= MAX_STRATEGY_DEPTH ||
            visited.has(value as object) ||
            !(Array.isArray(value) || (isObject(value) && !isClassInstance(value)))
        ) {
            return;
        }
        visited.add(value);
        for (const [key, child] of Object.entries(value)) {
            visit(childPath(path, value, key, child, result), child, depth + 1);
        }
    };
    visit('', config, 0);
    return result;
}

function childPath(
    path: string,
    parent: object,
    key: string,
    child: unknown,
    found: Map<string, StrategyChain>,
): string {
    if (!Array.isArray(parent)) {
        return path ? `${path}.${key}` : key;
    }
    const baseName = getStrategyChain(child)?.base.constructor.name;
    const byName = `${path}[${baseName ?? key}]`;
    return found.has(byName) ? `${path}[${key}]` : byName;
}

/**
 * Compares the chains before and after the `configuration` function of a plugin. Logs a warning
 * for each layer and each removal or priority record that the plugin dropped, for example by
 * assigning a plain strategy to the option.
 */
export function warnOnDroppedLayers(
    before: Map<string, StrategyChain>,
    after: Map<string, StrategyChain>,
    pluginName: string,
) {
    for (const [path, oldChain] of before) {
        const newChain = after.get(path) ?? findMovedChain(oldChain, before, after);
        if (newChain === oldChain) {
            continue;
        }
        const keeps = (layer: unknown) =>
            !!newChain &&
            (newChain.entries.some(e => e.layer === layer) || newChain.removed.includes(layer as any));
        const droppedLayers = oldChain.callOrder.filter(e => !keeps(e.layer)).map(e => e.layer.name);
        const droppedRemovals = oldChain.removed.filter(l => !newChain?.removed.includes(l)).map(l => l.name);
        const droppedPriorities = [...oldChain.priorities.keys()]
            .filter(l => !newChain?.priorities.has(l))
            .map(l => l.name);
        const parts = [
            droppedLayers.length ? `the layers ${droppedLayers.join(', ')}` : '',
            droppedRemovals.length ? `the removal of ${droppedRemovals.join(', ')}` : '',
            droppedPriorities.length ? `the priority of ${droppedPriorities.join(', ')}` : '',
        ].filter(Boolean);
        if (parts.length) {
            Logger.warn(
                `The plugin "${pluginName}" replaced "${path}" and dropped ${parts.join(' and ')}. ` +
                    'To change only the base strategy, use replaceBase(). To add a layer, use composeStrategy().',
            );
        }
    }
}

/**
 * The chain that a plugin gave another path, which is a chain in a list of strategies whose base
 * class `replaceBase()` changed: a new path with every layer of the old chain.
 */
function findMovedChain(
    oldChain: StrategyChain,
    before: Map<string, StrategyChain>,
    after: Map<string, StrategyChain>,
): StrategyChain | undefined {
    for (const [path, chain] of after) {
        if (
            !before.has(path) &&
            oldChain.entries.every(old => chain.entries.some(e => e.layer === old.layer))
        ) {
            return chain;
        }
    }
    return undefined;
}

/**
 * Logs each composed strategy with its layers in call order, and each layer that was composed again
 * with other options or another priority, which the chain ignored. Logs a warning for each two
 * layers with the same priority.
 */
export function logStrategyChains(chains: Map<string, StrategyChain>) {
    for (const [path, chain] of chains) {
        const names = [...chain.callOrder.map(e => e.layer.name), chain.base.constructor.name];
        Logger.info(`Strategy chain "${path}": ${names.join(' -> ')}`);
        for (const ignored of chain.ignored) {
            Logger.info(
                `The strategy layer "${ignored.layer.name}" was composed into "${path}" again, with other ` +
                    'options or another priority. A chain has each layer class one time, so the options and ' +
                    'the priority it was composed with first are used, and those of the project config win. ' +
                    'Use setLayerPriority() to change its priority.',
            );
        }
        for (let i = 1; i < chain.callOrder.length; i++) {
            const previous = chain.callOrder[i - 1];
            const current = chain.callOrder[i];
            if (previous.priority === current.priority) {
                Logger.warn(
                    `The strategy layers "${previous.layer.name}" and "${current.layer.name}" of "${path}" ` +
                        `have the same priority (${current.priority}), so they run in plugin order. ` +
                        'Set the priority of one of them in the project config to remove this warning.',
                );
            }
        }
    }
}

/**
 * The strategy options that are ordered lists. Core sorts them by priority.
 */
const strategyListOptions = [['orderOptions', 'activeOrderStrategy']] as const;

/**
 * Returns the entries of each strategy list option, by its path.
 */
export function findStrategyLists(config: RuntimeVendureConfig): Map<string, object[]> {
    const result = new Map<string, object[]>();
    for (const [optionsKey, key] of strategyListOptions) {
        const value = (config[optionsKey] as unknown as Record<string, unknown> | undefined)?.[key];
        if (value) {
            const list = toArray(value);
            result.set(`${optionsKey}.${key}`, withRemovalsOf(list, [...list]));
        }
    }
    return result;
}

function getEntryName(entry: object): string {
    const name = (entry as { name?: unknown }).name;
    return typeof name === 'string' ? name : entry.constructor.name;
}

/**
 * Compares the strategy lists before and after the `configuration` function of a plugin. Logs a
 * warning for each entry and each removal record that the plugin dropped, for example by assigning
 * a new array.
 */
export function warnOnDroppedListEntries(
    before: Map<string, object[]>,
    after: Map<string, object[]>,
    pluginName: string,
) {
    for (const [path, oldList] of before) {
        const newList = after.get(path) ?? [];
        const newClasses = newList.map(getListEntryClass);
        const newRemoved = getRemovedListEntryClasses(newList);
        const droppedEntries = oldList
            .filter(e => !(e instanceof RemovedStrategyListEntry))
            .filter(
                e => !newClasses.includes(getListEntryClass(e)) && !newRemoved.includes(getListEntryClass(e)),
            )
            .map(getEntryName);
        const droppedRemovals = getRemovedListEntryClasses(oldList)
            .filter(c => !newRemoved.includes(c))
            .map(c => c.name);
        const parts = [
            droppedEntries.length ? `the entries ${droppedEntries.join(', ')}` : '',
            droppedRemovals.length ? `the removal of ${droppedRemovals.join(', ')}` : '',
        ].filter(Boolean);
        if (parts.length) {
            Logger.warn(
                `The plugin "${pluginName}" replaced "${path}" and dropped ${parts.join(' and ')}. ` +
                    'To add an entry, use addStrategyToList(). To remove an entry, use removeStrategyFromList().',
            );
        }
    }
}

/**
 * Sorts each strategy list option that has an entry from `addStrategyToList()` or a removal
 * record, and writes the result to the config. Logs each sorted list in call order, and a warning
 * for two entries with the same priority if one of them came from `addStrategyToList()`.
 */
export function sortStrategyLists(config: RuntimeVendureConfig) {
    for (const [optionsKey, key] of strategyListOptions) {
        const options = config[optionsKey] as unknown as Record<string, unknown> | undefined;
        const value = options?.[key];
        if (!options || !Array.isArray(value)) {
            continue;
        }
        const list = value as object[];
        if (!getRemovedListEntryClasses(list).length && !list.some(e => hasListEntryPriority(e))) {
            continue;
        }
        const entries = sortStrategyList(list);
        options[key] = entries;
        const path = `${optionsKey}.${key}`;
        Logger.info(`Strategy list "${path}": ${entries.map(getEntryName).join(', ')}`);
        for (let i = 1; i < entries.length; i++) {
            const previous = entries[i - 1];
            const current = entries[i];
            const priority = getListEntryPriority(current);
            if (
                getListEntryPriority(previous) === priority &&
                (hasListEntryPriority(previous) || hasListEntryPriority(current))
            ) {
                Logger.warn(
                    `The entries "${getEntryName(previous)}" and "${getEntryName(current)}" of "${path}" ` +
                        `have the same priority (${priority}), so they run in plugin order. ` +
                        'Give one of them a different priority to remove this warning.',
                );
            }
        }
    }
}
