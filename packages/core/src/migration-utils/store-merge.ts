import { QueryRunner } from 'typeorm';

import { StoreMergeRun } from './store-merge-run';

// TODO(v4-channels P9-6): a priceLists mode, for B2B segments merged into price lists for customer groups
/**
 * @description
 * What {@link mergeStores} turns the source Stores into:
 *
 * - `markets`: their Markets move to the target Store, each with its currency, countries and tax
 *   settings. Use it for a Store per country or region of one brand.
 * - `salesChannels`: their SalesChannels move to the target Store, and each of their Markets is
 *   folded into the target's Market of the same currency. Use it for a Store per touchpoint, such as
 *   a web shop and an app with the same products and prices.
 *
 * @docsCategory migration
 * @docsPage mergeStores
 * @since 4.0.0
 */
export type StoreMergeMode = 'markets' | 'salesChannels';

/**
 * @description
 * Options of {@link previewStoreMerge} and {@link mergeStores}.
 *
 * @docsCategory migration
 * @docsPage mergeStores
 * @since 4.0.0
 */
export interface StoreMergeOptions {
    /** The code of the Store which receives the others. It keeps its id, code, token and settings. */
    target: string;
    /** The codes of the Stores to merge into the target. They are removed. */
    sources: string[];
    mode: StoreMergeMode;
}

/**
 * @description
 * A reason why the Stores can't be merged. Nothing is written while there is one.
 *
 * @docsCategory migration
 * @docsPage mergeStores
 * @since 4.0.0
 */
export interface StoreMergeBlocker {
    /** For example `pool-differs`, `slug-conflict` or `market-settings-differ` */
    code: string;
    message: string;
}

/**
 * @description
 * What {@link previewStoreMerge} found, and {@link mergeStores} did. A preview is the merge itself,
 * run in a transaction which is rolled back, so its counts are those the merge writes.
 *
 * @docsCategory migration
 * @docsPage mergeStores
 * @since 4.0.0
 */
export interface StoreMergePreview {
    mode: StoreMergeMode;
    target: string;
    sources: string[];
    /** Whether the merge was written. Always false for a preview. */
    applied: boolean;
    /** When not empty, nothing is merged. */
    blocking: StoreMergeBlocker[];
    /**
     * The role assignments of the source Stores, which now apply in the target Store. `widened`
     * lists those whose user had no assignment of the role in the target Store: they see the data
     * of every merged Store from now on. `duplicates` were dropped, because the target Store had them.
     */
    roleAssignments: {
        moved: number;
        duplicates: number;
        widened: Array<{ user: string; role: string; from: string }>;
    };
    /** Each Market of a source Store: moved to the target, or merged into a target Market. */
    markets: Array<{
        code: string;
        from: string;
        currencyCode: string;
        movedAs?: string;
        mergedInto?: string;
    }>;
    /**
     * Each SalesChannel of the source Stores, which moves with its token, so that every token opens
     * the target Store. `allowedMarkets` is set when the merge limits the SalesChannel to the Markets
     * of its old Store, for a SalesChannel of the target as well.
     */
    salesChannels: Array<{
        code: string;
        token: string;
        from: string;
        movedAs?: string;
        defaultMarket: string | null;
        allowedMarkets?: string[];
    }>;
    catalog: {
        globalCatalog: string;
        /**
         * The ProductStore, CollectionStore and Listing rows which moved, those dropped because the
         * target had one, and those written or changed to list the union of the merged catalogs.
         */
        rows: { moved: number; duplicates: number; written: number; changed: number };
        /** The exclusion rows written, so that each Market or SalesChannel offers what its Store offered. */
        exclusions: {
            marketProducts: number;
            marketVariants: number;
            salesChannelProducts: number;
            salesChannelVariants: number;
        };
        /** Collections which only some of the merged Stores listed. A Collection has no Market gate, so the merged Store lists them everywhere. */
        widenedCollections: string[];
    };
    priceLists: Array<{
        code: string;
        from: string;
        currencyCode: string;
        /**
         * - `base`: the target's base list for its currency.
         * - `market-limited`: no longer a base list, limited to `markets` with priority 1, because
         *   the target has a base list in the currency.
         * - `limited-to-markets`: a list which applied in every Market of its Store, now limited to
         *   those Markets.
         * - `disabled`: a list (including a demoted source base list) in a currency which its Store
         *   had no Market for, so it applied nowhere. It is disabled, so it does not start to apply
         *   in the merged Markets.
         * - `entries-merged`: a base list whose prices the target's base list of the currency took.
         * - `widened`: salesChannels mode, a list other than a base list. A price list cannot be
         *   limited to SalesChannels, so it now applies in every SalesChannel of the merged Store.
         * - `moved`: any other list.
         */
        action:
            | 'base'
            | 'market-limited'
            | 'limited-to-markets'
            | 'disabled'
            | 'entries-merged'
            | 'widened'
            | 'moved';
        movedAs?: string;
        markets?: string[];
        /** For `entries-merged`: the entries the target's list took. The others were equal. */
        entries?: number;
    }>;
    /** Promotions with the same configuration in several merged Stores, which become one, and those limited to the SalesChannels of the Stores which had them. */
    promotions: Array<{
        name: string;
        couponCode: string | null;
        stores: string[];
        /** The duplicates which were soft-deleted. */
        removed: number;
        /**
         * The Orders which used a duplicate, and now count as using the kept Promotion: its usage
         * limits count them, so a used single-use coupon stays used.
         */
        usagesMoved?: number;
        /** The SalesChannels which a `sales_channel` condition now limits the Promotion to. */
        limitedToSalesChannels?: string[];
    }>;
    shippingMethods: Array<{
        code: string;
        from: string;
        /**
         * - `removed-duplicate`: the same code and configuration as the kept method; soft-deleted.
         * - `renamed`: the same code as another method, another configuration; renamed to `movedAs`.
         * - `widened`: a method which not every merged Store had. A shipping method cannot be
         *   limited to Markets or SalesChannels, so it is now offered wherever the merged Store sells.
         * - `moved`: a source's method which every merged Store had.
         */
        action: 'moved' | 'removed-duplicate' | 'renamed' | 'widened';
        movedAs?: string;
        /** For `renamed`: whether it is widened as well. */
        widened?: boolean;
    }>;
    paymentMethods: Array<{
        code: string;
        from: string;
        /**
         * - `removed-duplicate`: the same code (and configuration) as the kept method; deleted. The
         *   rows which referenced it by id, such as those of plugin tables, now reference the kept one.
         * - `limited-to-markets`: markets mode, the kept method is limited to the Markets where a
         *   method of its code was offered.
         * - `limited-to-sales-channels`: the kept method is newly limited to the SalesChannels through
         *   which a method of its code was offered. In salesChannels mode this is how the merge keeps
         *   each method where it was offered; in markets mode it carries over a SalesChannel limit of
         *   a method of its code.
         * - `moved`: a source's method, offered as before.
         */
        action: 'moved' | 'removed-duplicate' | 'limited-to-markets' | 'limited-to-sales-channels';
        markets?: string[];
        /**
         * The codes of the SalesChannels the kept method is limited to, when it is limited to some.
         */
        salesChannels?: string[];
        /** For `removed-duplicate`: the rows of other tables which referenced it, re-pointed to the kept method. */
        referencesMoved?: number;
    }>;
    /** The Markets or SalesChannels which were given the stock locations of their old Store, because the merged Store has more. */
    stockLocations: Array<{ market?: string; salesChannel?: string; locations: string[] }>;
    customers: { moved: number; duplicates: number };
    /** The Orders which moved to the target Store, by source Store. They keep their SalesChannel, and their Market or its counterpart in the target. */
    orders: Record<string, number>;
    settings: { moved: number; conflicts: Array<{ key: string; scope: string }> };
    /** Store settings where a source differs from the target. The target's value applies. */
    storeSettingDifferences: Array<{ store: string; field: string; value: unknown; target: unknown }>;
    /** The rows changed, by table, including those of plugin entities. */
    rowsChanged: Record<string, number>;
    removedStores: string[];
    notes: string[];
}

/**
 * @description
 * Shows what {@link mergeStores} would do, without changing anything: it runs the merge in a
 * transaction, or a savepoint of the runner's transaction, and rolls it back. Its `blocking` list
 * says why the Stores can't be merged.
 *
 * @docsCategory migration
 * @docsPage mergeStores
 * @since 4.0.0
 */
export async function previewStoreMerge(
    queryRunner: QueryRunner,
    options: StoreMergeOptions,
): Promise<StoreMergePreview> {
    await queryRunner.startTransaction();
    try {
        return await new StoreMergeRun(queryRunner, options).run();
    } finally {
        await queryRunner.rollbackTransaction();
    }
}

/**
 * @description
 * Merges several Stores into the Markets or SalesChannels of one target Store, in one transaction:
 * the source Stores' Markets or SalesChannels, Orders, customers, role assignments, catalog rows,
 * price lists, promotions, methods, settings and every row they own, also those of plugin entities,
 * move to the target. The source Stores are then removed. See the
 * [upgrade guide](/developer-guide/migrating-from-v3/database-migration#merging-stores) for
 * what moves where.
 *
 * It throws, and writes nothing, when a blocker of {@link previewStoreMerge} applies, and when
 * `expectedPreview` is given and the merge differs from it, as when the data changed since a person
 * agreed to the preview.
 *
 * Restart the servers and workers afterwards, and rebuild the search index.
 *
 * @example
 * ```ts
 * const preview = await previewStoreMerge(queryRunner, { target: 'de', sources: ['at', 'ch'], mode: 'markets' });
 * // ...show the preview...
 * await mergeStores(queryRunner, { target: 'de', sources: ['at', 'ch'], mode: 'markets', expectedPreview: preview });
 * ```
 *
 * @docsCategory migration
 * @docsPage mergeStores
 * @docsWeight 0
 * @since 4.0.0
 */
export async function mergeStores(
    queryRunner: QueryRunner,
    options: StoreMergeOptions & { expectedPreview?: StoreMergePreview },
): Promise<StoreMergePreview> {
    const { expectedPreview, ...mergeOptions } = options;
    await queryRunner.startTransaction();
    let open = true;
    try {
        const result = await new StoreMergeRun(queryRunner, mergeOptions).run();
        if (result.blocking.length) {
            throw new Error(
                `mergeStores: the Stores can't be merged:\n${result.blocking.map(b => `- ${b.message}`).join('\n')}`,
            );
        }
        const differing = expectedPreview ? differingFields(result, expectedPreview) : [];
        if (differing.length) {
            throw new Error(
                `mergeStores: the merge differs from the expected preview in ${differing.join(', ')}, so the data ` +
                    'changed since it was made. Nothing was written. Preview the merge again.',
            );
        }
        open = false;
        await queryRunner.commitTransaction();
        return { ...result, applied: true };
    } catch (e) {
        if (open) {
            await queryRunner.rollbackTransaction();
        }
        throw e;
    }
}

/** The fields of the preview in which the merge differs from it */
function differingFields(merge: StoreMergePreview, preview: StoreMergePreview): string[] {
    const fields = new Set([...Object.keys(merge), ...Object.keys(preview)]);
    fields.delete('applied');
    return [...fields].filter(
        field =>
            JSON.stringify(merge[field as keyof StoreMergePreview]) !==
            JSON.stringify(preview[field as keyof StoreMergePreview]),
    );
}
