import { Injectable } from '@nestjs/common';
import {
    CreatePriceListEntryInput,
    CreatePriceListInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    PriceListEntryType,
    PriceListTargetInput,
    UpdatePriceListInput,
} from '@vendure/common/lib/generated-types';
import { DeepPartial, ID, PaginatedList } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import { In, IsNull, Repository } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../common/constants';
import { EntityNotFoundError, UserInputError } from '../../common/error/errors';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { applyOwnerFilter } from '../../connection/owner-filter';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Listing } from '../../entity/listing/listing.entity';
import { Market } from '../../entity/market/market.entity';
import { PriceListEntry } from '../../entity/price-list/price-list-entry.entity';
import { PriceListTarget } from '../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { EventBus } from '../../event-bus/event-bus';
import { PriceListEntryEvent } from '../../event-bus/events/price-list-entry-event';
import { PriceListEvent } from '../../event-bus/events/price-list-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker, SELLER_OWNABLE } from '../helpers/owner-access-checker/owner-access-checker';
import {
    GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX,
    isGlobalDefaultPriceList,
} from '../helpers/price-list/global-default-price-list';
import { assertPriceListEntryRules, assertPriceListRules } from '../helpers/price-list/price-list-rules';
import { getReadableOwners, isReadableOwned, isVisibleInStore } from '../helpers/utils/owner-scope';
import { patchEntity } from '../helpers/utils/patch-entity';

import { BuyerTargetService } from './buyer-target.service';
import { ListingService } from './listing.service';
import { ProductVariantService } from './product-variant.service';

/** Maximum rows per bulk upsert statement. */
const UPSERT_ENTRIES_MAX_CHUNK_SIZE = 200;
/** Upper bound on bound parameters per upsert statement across Postgres, MySQL and SQLite. */
const UPSERT_ENTRIES_MAX_PARAMS = 2000;
/** Maximum IDs per `IN (...)` query. */
const ID_CHUNK_SIZE = 500;

/**
 * @description
 * Contains methods relating to {@link PriceList} and {@link PriceListEntry} entities.
 *
 * A context reads the global lists and those of its Store; a global context reads every list.
 * A list's owner, or a global admin, may edit it. Base lists are created and deleted with their
 * Store, never through this service, and their base flag can't be changed.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class PriceListService {
    constructor(
        private buyerTargetService: BuyerTargetService,
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private ownerAccessChecker: OwnerAccessChecker,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private productVariantService: ProductVariantService,
        private listingService: ListingService,
        private requestContextCache: RequestContextCacheService,
    ) {}

    /**
     * @description
     * Returns the lists that the context can read: the global lists, and those of its Store. Their
     * Markets and targets are always loaded.
     */
    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<PriceList>,
        relations?: RelationPaths<PriceList>,
    ): Promise<PaginatedList<PriceList>> {
        return this.listQueryBuilder
            .build(PriceList, options, {
                ctx,
                relations: Array.from(new Set([...(relations ?? []), 'markets', 'targets'])),
                owners: getReadableOwners(ctx),
            })
            .getManyAndCount()
            .then(([items, totalItems]) => ({ items, totalItems }));
    }

    /**
     * @description
     * Returns the list, with its Markets and targets, if the context can read it.
     */
    async findOne(ctx: RequestContext, id: ID): Promise<PriceList | undefined> {
        const list = await this.connection.getRepository(ctx, PriceList).findOne({
            where: { id },
            relations: { markets: true, targets: true },
        });
        return list && isReadableOwned(ctx, list) ? list : undefined;
    }

    /**
     * @description
     * Returns the ids of the Markets that the list names. A list which names none applies in every
     * Market of its currency.
     */
    async getMarketIds(ctx: RequestContext, list: PriceList): Promise<ID[]> {
        if (list.markets) {
            return list.markets.map(market => market.id);
        }
        return this.getMarketIdsLoader(ctx).load(list.id);
    }

    /**
     * @description
     * Returns the targets of the list, sorted by type and then targetId.
     */
    async getTargets(ctx: RequestContext, list: PriceList): Promise<PriceListTarget[]> {
        if (list.targets) {
            return [...list.targets].sort((a, b) =>
                `${a.type}:${a.targetId}`.localeCompare(`${b.type}:${b.targetId}`),
            );
        }
        return this.getTargetsLoader(ctx).load(list.id);
    }

    /**
     * @description
     * Returns the ProductVariant of the entry (batched via {@link ProductVariantService}.findByIds(),
     * excluding soft-deleted variants), unless it is already loaded.
     */
    async getEntryVariant(ctx: RequestContext, entry: PriceListEntry): Promise<ProductVariant | undefined> {
        return entry.productVariant ?? (await this.getEntryVariantLoader(ctx).load(entry.productVariantId));
    }

    /**
     * @description
     * Returns the entries of a list that the context can read. Their ProductVariants are loaded in
     * one batch.
     */
    async findEntries(
        ctx: RequestContext,
        priceListId: ID,
        options?: ListQueryOptions<PriceListEntry>,
        relations?: RelationPaths<PriceListEntry>,
    ): Promise<PaginatedList<PriceListEntry>> {
        await this.getReadableOrThrow(ctx, priceListId);
        return this.listQueryBuilder
            .build(PriceListEntry, options, {
                ctx,
                relations: relations ?? [],
                where: { priceListId },
            })
            .getManyAndCount()
            .then(async ([items, totalItems]) => ({
                items: await this.withVariants(ctx, items),
                totalItems,
            }));
    }

    /**
     * @description
     * Returns the entries of a ProductVariant in every list that the context can read, with their
     * lists, so that the variant's prices can be compared across currencies and Markets. Without a
     * sort, the entries of base lists come first, then by currency, priority and minimum quantity.
     *
     * @since 4.0.0
     */
    findEntriesOfVariant(
        ctx: RequestContext,
        productVariantId: ID,
        options?: ListQueryOptions<PriceListEntry>,
    ): Promise<PaginatedList<PriceListEntry>> {
        const qb = this.listQueryBuilder.build(PriceListEntry, options, {
            ctx,
            where: { productVariantId },
        });
        qb.innerJoinAndSelect(`${qb.alias}.priceList`, 'entryPriceList');
        const owners = getReadableOwners(ctx);
        if (owners) {
            applyOwnerFilter(qb, owners, 'entryPriceList');
        }
        if (!options?.sort || Object.keys(options.sort).length === 0) {
            // Base prices first, so a first page always holds them
            qb.orderBy('entryPriceList.isBase', 'DESC')
                .addOrderBy('entryPriceList.currencyCode', 'ASC')
                .addOrderBy('entryPriceList.priority', 'DESC')
                .addOrderBy(`${qb.alias}.minQuantity`, 'ASC');
        }
        // A stable order across pages, also for a sort the caller gives
        qb.addOrderBy(`${qb.alias}.id`, 'ASC');
        return qb.getManyAndCount().then(([items, totalItems]) => ({ items, totalItems }));
    }

    /**
     * @description
     * Returns the list of the entry, unless it is already loaded.
     *
     * @since 4.0.0
     */
    async getEntryPriceList(ctx: RequestContext, entry: PriceListEntry): Promise<PriceList | undefined> {
        return entry.priceList ?? (await this.getEntryPriceListLoader(ctx).load(entry.priceListId));
    }

    private getMarketIdsLoader(ctx: RequestContext): DataLoader<ID, ID[], string> {
        return this.requestContextCache.get(
            ctx,
            'PriceListService.marketIdsLoader',
            () =>
                new DataLoader<ID, ID[], string>(
                    async priceListIds => {
                        const lists = await this.connection.getRepository(ctx, PriceList).find({
                            where: { id: In([...priceListIds]) },
                            relations: { markets: true },
                            select: { id: true, markets: { id: true } },
                        });
                        const byId = new Map(
                            lists.map(l => [String(l.id), (l.markets ?? []).map(m => m.id)]),
                        );
                        return priceListIds.map(id => byId.get(String(id)) ?? []);
                    },
                    { maxBatchSize: ID_CHUNK_SIZE, cacheKeyFn: String },
                ),
        );
    }

    private getTargetsLoader(ctx: RequestContext): DataLoader<ID, PriceListTarget[], string> {
        return this.requestContextCache.get(
            ctx,
            'PriceListService.targetsLoader',
            () =>
                new DataLoader<ID, PriceListTarget[], string>(
                    async priceListIds => {
                        const targets = await this.connection.getRepository(ctx, PriceListTarget).find({
                            where: { priceListId: In([...priceListIds]) },
                        });
                        const byList = new Map<string, PriceListTarget[]>();
                        for (const target of targets) {
                            const key = String(target.priceListId);
                            const list = byList.get(key) ?? [];
                            list.push(target);
                            byList.set(key, list);
                        }
                        return priceListIds.map(id =>
                            (byList.get(String(id)) ?? []).sort((a, b) =>
                                `${a.type}:${a.targetId}`.localeCompare(`${b.type}:${b.targetId}`),
                            ),
                        );
                    },
                    { maxBatchSize: ID_CHUNK_SIZE, cacheKeyFn: String },
                ),
        );
    }

    private getEntryVariantLoader(ctx: RequestContext): DataLoader<ID, ProductVariant | undefined, string> {
        return this.requestContextCache.get(
            ctx,
            'PriceListService.entryVariantLoader',
            () =>
                new DataLoader<ID, ProductVariant | undefined, string>(
                    async variantIds => {
                        const variants = await this.productVariantService.findByIds(ctx, [...variantIds]);
                        const byId = new Map(
                            variants.filter(v => v.deletedAt == null).map(v => [String(v.id), v]),
                        );
                        return variantIds.map(id => byId.get(String(id)));
                    },
                    { maxBatchSize: ID_CHUNK_SIZE, cacheKeyFn: String },
                ),
        );
    }

    private getEntryPriceListLoader(ctx: RequestContext): DataLoader<ID, PriceList | undefined, string> {
        return this.requestContextCache.get(
            ctx,
            'PriceListService.entryPriceListLoader',
            () =>
                new DataLoader<ID, PriceList | undefined, string>(
                    async priceListIds => {
                        const lists = await this.connection.getRepository(ctx, PriceList).find({
                            where: { id: In([...priceListIds]) },
                            relations: { markets: true, targets: true },
                        });
                        const byId = new Map<string, PriceList>();
                        for (const list of lists) {
                            if (isReadableOwned(ctx, list)) {
                                byId.set(String(list.id), list);
                            }
                        }
                        return priceListIds.map(id => byId.get(String(id)));
                    },
                    { maxBatchSize: ID_CHUNK_SIZE, cacheKeyFn: String },
                ),
        );
    }

    /**
     * @description
     * Creates a list owned by the given owner, or by the context's Store. Without targets, the list
     * targets the public.
     */
    async create(ctx: RequestContext, input: CreatePriceListInput): Promise<PriceList> {
        const owner = await this.ownerAccessChecker.resolveCreateOwner(
            ctx,
            input.owner,
            [Permission.CreateCatalog, Permission.CreatePriceList],
            SELLER_OWNABLE,
        );
        const list = new PriceList({
            ...owner,
            name: input.name,
            code: input.code,
            currencyCode: input.currencyCode,
            pricesIncludeTax: input.pricesIncludeTax ?? null,
            priority: input.priority ?? 0,
            validFrom: input.validFrom ?? null,
            validUntil: input.validUntil ?? null,
            enabled: input.enabled ?? true,
            isBase: input.isBase ?? false,
            percentageAdjustment: input.percentageAdjustment ?? null,
            customFields: input.customFields,
        });
        list.targets = toTargets(input.targets ?? [{ type: PUBLIC_BUYER_TARGET_TYPE }]);
        list.markets = await this.getAllowedMarkets(ctx, list, input.marketIds ?? []);
        this.assertRules(list);
        await this.assertBaseAllowed(ctx, list);
        await this.assertTargetsExist(ctx, list);
        this.assertCodeNotReserved(list);
        await this.assertCodeFree(ctx, list);
        const saved = await this.connection.getRepository(ctx, PriceList).save(list);
        await this.customFieldRelationService.updateRelations(ctx, PriceList, input, saved);
        await this.eventBus.publish(new PriceListEvent(ctx, saved, 'created', input));
        return assertFound(this.findOne(ctx, saved.id));
    }

    /**
     * @description
     * Updates a list. Given targets or Markets replace the current ones.
     */
    async update(ctx: RequestContext, input: UpdatePriceListInput): Promise<PriceList> {
        const list = await this.getReadableOrThrow(ctx, input.id);
        await this.ownerAccessChecker.assertCanEdit(ctx, list, [
            Permission.UpdateCatalog,
            Permission.UpdatePriceList,
        ]);
        const { marketIds, targets, ...fields } = input;
        // A Store base list's pricesIncludeTax follows the Store's Markets in its currency: change it on the Market
        if (
            list.isBase &&
            list.ownerStoreId != null &&
            fields.pricesIncludeTax != null &&
            fields.pricesIncludeTax !== list.pricesIncludeTax
        ) {
            throw new UserInputError('error.price-list-base-prices-include-tax');
        }
        const originalCode = list.code;
        // Vendure finds a global default list by its code, so a renamed one would be created again
        if (input.code != null && input.code !== originalCode && isGlobalDefaultPriceList(list)) {
            throw new UserInputError('error.price-list-global-default-code-fixed', { code: originalCode });
        }
        const updated = patchEntity(list, fields);
        if (targets) {
            updated.targets = mergeTargets(list.targets, toTargets(targets));
        }
        if (marketIds) {
            updated.markets = await this.getAllowedMarkets(ctx, updated, marketIds);
        }
        this.assertRules(updated);
        if (targets) {
            await this.assertTargetsExist(ctx, updated);
        }
        if (input.code != null && input.code !== originalCode) {
            this.assertCodeNotReserved(updated);
        }
        if (input.code != null) {
            await this.assertCodeFree(ctx, updated);
        }
        await this.connection.getRepository(ctx, PriceList).save(updated);
        await this.customFieldRelationService.updateRelations(ctx, PriceList, input, updated);
        await this.eventBus.publish(new PriceListEvent(ctx, updated, 'updated', input));
        return assertFound(this.findOne(ctx, updated.id));
    }

    /**
     * @description
     * Deletes a list with its entries. A base list or a global default list is not deleted.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const list = await this.getReadableOrThrow(ctx, id);
        await this.ownerAccessChecker.assertCanEdit(ctx, list, [
            Permission.DeleteCatalog,
            Permission.DeletePriceList,
        ]);
        if (list.isBase) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.price-list-base-cannot-be-deleted'),
            };
        }
        if (isGlobalDefaultPriceList(list)) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.price-list-global-default-cannot-be-deleted'),
            };
        }
        const deleted = new PriceList(list);
        await this.connection.getRepository(ctx, PriceList).remove(list);
        await this.eventBus.publish(new PriceListEvent(ctx, deleted, 'deleted', id));
        return { result: DeletionResult.DELETED };
    }

    /**
     * @description
     * Deletes the lists, as `delete()` does for each, and returns a response per id.
     */
    async deleteMany(ctx: RequestContext, ids: ID[]): Promise<DeletionResponse[]> {
        const results: DeletionResponse[] = [];
        for (const id of ids) {
            results.push(await this.delete(ctx, id));
        }
        return results;
    }

    /**
     * @description
     * Creates or updates entries of a list. An entry is identified by its variant and
     * `minQuantity`: an existing one is updated, and any other is created. Each variant must be one
     * that the list's owner can price: a global variant, or, for a Store's list, one of the Store's
     * own.
     */
    async upsertEntries(
        ctx: RequestContext,
        priceListId: ID,
        inputs: CreatePriceListEntryInput[],
    ): Promise<PriceListEntry[]> {
        const list = await this.getEditableOrThrow(ctx, priceListId);
        const entries = inputs.map(input => ({ ...input, minQuantity: input.minQuantity ?? 1 }));
        assertPriceListEntryRules({ isBase: list.isBase, isGlobal: isGlobalList(list) }, entries);
        const uniqueVariantIds = deduplicateIds(entries.map(e => e.productVariantId));
        await this.assertVariantsAllowed(ctx, list, uniqueVariantIds);
        if (!entries.length) {
            await this.eventBus.publish(new PriceListEntryEvent(ctx, list, [], 'upserted'));
            return [];
        }

        const repository = this.connection.getRepository(ctx, PriceListEntry);
        const scalarCustomFieldColumns = getScalarCustomFieldColumns(repository);
        const hasCustomFieldInput =
            scalarCustomFieldColumns.length > 0 && entries.some(e => e.customFields != null);
        // Only pre-load existing rows when scalar custom fields are being written, so partial
        // customFields inputs (or entries without customFields in a mixed batch) merge with
        // existing values rather than overwriting them with NULL.
        const existingByKey = hasCustomFieldInput
            ? await this.findEntriesByVariantIds(repository, list.id, uniqueVariantIds)
            : new Map<string, PriceListEntry>();

        const now = new Date();
        const payloads: Array<DeepPartial<PriceListEntry>> = entries.map(input => {
            const isFixed = input.type === PriceListEntryType.FIXED_PRICE;
            const payload: DeepPartial<PriceListEntry> = {
                priceListId: list.id,
                productVariantId: input.productVariantId,
                minQuantity: input.minQuantity,
                type: input.type,
                price: isFixed ? input.price : null,
                percentage: isFixed ? null : input.percentage,
                updatedAt: now,
            };
            if (hasCustomFieldInput) {
                const match = existingByKey.get(entryKey(input.productVariantId, input.minQuantity));
                const mergedCustomFields = mergeScalarCustomFields(
                    scalarCustomFieldColumns,
                    match?.customFields as Record<string, any> | undefined,
                    input.customFields as Record<string, any> | undefined,
                );
                if (mergedCustomFields) {
                    payload.customFields = mergedCustomFields;
                }
            }
            return payload;
        });

        const columnsPerRow = 7 + (hasCustomFieldInput ? scalarCustomFieldColumns.length : 0);
        const upsertChunkSize = Math.min(
            UPSERT_ENTRIES_MAX_CHUNK_SIZE,
            Math.max(1, Math.floor(UPSERT_ENTRIES_MAX_PARAMS / columnsPerRow)),
        );
        for (const chunk of chunkArray(payloads, upsertChunkSize)) {
            await repository.upsert(chunk as any, ['priceListId', 'productVariantId', 'minQuantity']);
        }

        const savedByKey = await this.findEntriesByVariantIds(repository, list.id, uniqueVariantIds);
        const saved: PriceListEntry[] = [];
        for (const input of entries) {
            const entry = savedByKey.get(entryKey(input.productVariantId, input.minQuantity));
            if (!entry) {
                throw new Error(
                    `Upserted PriceListEntry not found for variant ${String(input.productVariantId)} and minQuantity ${input.minQuantity}`,
                );
            }
            if (input.customFields) {
                await this.customFieldRelationService.updateRelations(ctx, PriceListEntry, input, entry);
            }
            saved.push(entry);
        }
        await this.eventBus.publish(new PriceListEntryEvent(ctx, list, saved, 'upserted'));
        return this.withVariants(ctx, saved);
    }

    /**
     * @description
     * Deletes the entries of the list with the given ids. Ids of other lists' entries are ignored,
     * and if none is the list's, nothing is deleted.
     */
    async deleteEntries(ctx: RequestContext, priceListId: ID, ids: ID[]): Promise<DeletionResponse> {
        const list = await this.getEditableOrThrow(ctx, priceListId);
        const repository = this.connection.getRepository(ctx, PriceListEntry);
        const entries: PriceListEntry[] = [];
        for (const idChunk of chunkArray(ids, ID_CHUNK_SIZE)) {
            entries.push(...(await repository.find({ where: { id: In(idChunk), priceListId } })));
        }
        if (!entries.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.price-list-entries-not-found'),
            };
        }
        const deleted = entries.map(e => new PriceListEntry(e));
        for (const entryChunk of chunkArray(entries, ID_CHUNK_SIZE)) {
            await repository.remove(entryChunk);
        }
        await this.eventBus.publish(new PriceListEntryEvent(ctx, list, deleted, 'deleted'));
        return { result: DeletionResult.DELETED };
    }

    private async findEntriesByVariantIds(
        repository: Repository<PriceListEntry>,
        priceListId: ID,
        variantIds: ID[],
    ): Promise<Map<string, PriceListEntry>> {
        const byKey = new Map<string, PriceListEntry>();
        for (const idChunk of chunkArray(variantIds, ID_CHUNK_SIZE)) {
            const rows = await repository.find({
                where: {
                    priceListId,
                    productVariantId: In(idChunk),
                },
            });
            for (const row of rows) {
                byKey.set(entryKey(row.productVariantId, row.minQuantity), row);
            }
        }
        return byKey;
    }

    /** Loads the ProductVariants of the entries in batched queries, as `ProductVariantService.findByIds()` does. */
    private async withVariants(ctx: RequestContext, entries: PriceListEntry[]): Promise<PriceListEntry[]> {
        const ids = deduplicateIds(entries.map(e => e.productVariantId));
        if (!ids.length) {
            return entries;
        }
        const byId = new Map<string, ProductVariant>();
        for (const idChunk of chunkArray(ids, ID_CHUNK_SIZE)) {
            const variants = await this.productVariantService.findByIds(ctx, idChunk);
            for (const variant of variants) {
                byId.set(String(variant.id), variant);
            }
        }
        for (const entry of entries) {
            const variant = byId.get(String(entry.productVariantId));
            if (variant) {
                entry.productVariant = variant;
            }
        }
        return entries;
    }

    private async getReadableOrThrow(ctx: RequestContext, id: ID): Promise<PriceList> {
        const list = await this.findOne(ctx, id);
        if (!list) {
            throw new EntityNotFoundError('PriceList', id);
        }
        return list;
    }

    private async getEditableOrThrow(ctx: RequestContext, id: ID): Promise<PriceList> {
        const list = await this.getReadableOrThrow(ctx, id);
        await this.ownerAccessChecker.assertCanEdit(ctx, list, [
            Permission.UpdateCatalog,
            Permission.UpdatePriceList,
        ]);
        return list;
    }

    private assertRules(list: PriceList) {
        assertPriceListRules({
            isGlobal: isGlobalList(list),
            isBase: list.isBase,
            isGlobalDefault: isGlobalDefaultPriceList(list),
            marketCount: list.markets.length,
            pricesIncludeTax: list.pricesIncludeTax,
            priority: list.priority,
            validFrom: list.validFrom ? new Date(list.validFrom) : null,
            validUntil: list.validUntil ? new Date(list.validUntil) : null,
            enabled: list.enabled,
            percentageAdjustment: list.percentageAdjustment,
            targets: list.targets,
            targetTypes: this.buyerTargetService.getTargetTypes(),
        });
    }

    /**
     * Only a Seller marks a list as its base, once per currency: a Store's base lists are created
     * with the Store, and global lists have none (RFC 6.7).
     */
    private async assertBaseAllowed(ctx: RequestContext, list: PriceList) {
        if (!list.isBase) {
            return;
        }
        if (list.ownerSellerId == null) {
            throw new UserInputError('error.price-list-base-seller-only');
        }
        const existing = await this.connection.getRepository(ctx, PriceList).exists({
            where: { ownerSellerId: list.ownerSellerId, isBase: true, currencyCode: list.currencyCode },
        });
        if (existing) {
            throw new UserInputError('error.price-list-base-exists', { currencyCode: list.currencyCode });
        }
    }

    /**
     * Each target must exist and be within reach of the list's owner. Global lists only target the
     * public, which the rules check.
     */
    private async assertTargetsExist(ctx: RequestContext, list: PriceList) {
        for (const { type, targetId } of list.targets) {
            const found = await this.buyerTargetService.hasTarget(
                ctx,
                { type, targetId },
                { storeId: list.ownerStoreId, sellerId: list.ownerSellerId },
            );
            if (!found) {
                throw new UserInputError('error.price-list-target-not-found', { type, targetId });
            }
        }
    }

    /**
     * The global default lists are found by their code, so no other global list may take one. Only
     * a new code is checked: the global default lists themselves are not created here.
     */
    private assertCodeNotReserved(list: PriceList) {
        if (
            list.ownerStoreId == null &&
            list.ownerSellerId == null &&
            list.code.startsWith(GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX)
        ) {
            throw new UserInputError('error.price-list-code-reserved', {
                code: list.code,
                prefix: GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX,
            });
        }
    }

    private async assertCodeFree(ctx: RequestContext, list: PriceList) {
        const match = await this.connection.getRepository(ctx, PriceList).findOne({
            where: {
                code: list.code,
                ownerStoreId: list.ownerStoreId ?? IsNull(),
                ownerSellerId: list.ownerSellerId ?? IsNull(),
            },
            select: { id: true },
        });
        if (match && (list.id == null || !idsAreEqual(match.id, list.id))) {
            throw new UserInputError('error.price-list-code-taken', { code: list.code });
        }
    }

    /**
     * The named Markets must be in the list's currency. A Store's list may name only that Store's
     * Markets, and a Seller's list only the Markets of the Stores it sells in: those of its approved
     * Listings.
     */
    private async getAllowedMarkets(
        ctx: RequestContext,
        list: PriceList,
        marketIds: ID[],
    ): Promise<Market[]> {
        if (!marketIds.length) {
            return [];
        }
        const markets = await this.connection
            .getRepository(ctx, Market)
            .find({ where: { id: In(marketIds) }, select: { id: true, storeId: true, currencyCode: true } });
        const ownerStoreIds =
            list.ownerSellerId != null
                ? await this.listingService.getStoreIdsOfSeller(ctx, list.ownerSellerId)
                : list.ownerStoreId != null
                  ? [list.ownerStoreId]
                  : undefined;
        for (const id of marketIds) {
            const market = markets.find(m => idsAreEqual(m.id, id));
            const allowed =
                market != null &&
                market.currencyCode === list.currencyCode &&
                (ownerStoreIds == null ||
                    ownerStoreIds.some(storeId => idsAreEqual(storeId, market.storeId)));
            if (!allowed) {
                throw new UserInputError('error.price-list-market-not-allowed', { marketId: id });
            }
        }
        return markets;
    }

    private async getVariantIdsListedBySeller(
        ctx: RequestContext,
        sellerId: ID,
        variantIds: ID[],
    ): Promise<Set<string>> {
        const listed = new Set<string>();
        for (const idChunk of chunkArray(variantIds, ID_CHUNK_SIZE)) {
            const listings = await this.connection.getRepository(ctx, Listing).find({
                where: { sellerId, productVariantId: In(idChunk) },
                select: { id: true, productVariantId: true },
            });
            for (const listing of listings) {
                listed.add(String(listing.productVariantId));
            }
        }
        return listed;
    }

    private async assertVariantsAllowed(ctx: RequestContext, list: PriceList, variantIds: ID[]) {
        if (!variantIds.length) {
            return;
        }
        const variantsById = new Map<string, { id: ID; ownerStoreId: ID | null; ownerSellerId: ID | null }>();
        for (const idChunk of chunkArray(variantIds, ID_CHUNK_SIZE)) {
            const variants = await this.connection
                .getRepository(ctx, ProductVariant)
                .createQueryBuilder('variant')
                .innerJoin('variant.product', 'product')
                .select('variant.id', 'id')
                .addSelect('product.ownerStoreId', 'ownerStoreId')
                .addSelect('product.ownerSellerId', 'ownerSellerId')
                .where('variant.id IN (:...ids)', { ids: idChunk })
                .andWhere('variant.deletedAt IS NULL')
                .getRawMany<{ id: ID; ownerStoreId: ID | null; ownerSellerId: ID | null }>();
            for (const variant of variants) {
                variantsById.set(String(variant.id), variant);
            }
        }
        const listedBySeller =
            list.ownerSellerId == null
                ? new Set<string>()
                : await this.getVariantIdsListedBySeller(ctx, list.ownerSellerId, variantIds);
        for (const id of variantIds) {
            const variant = variantsById.get(String(id));
            const allowed =
                variant != null &&
                (list.ownerSellerId == null
                    ? isVisibleInStore(variant, list.ownerStoreId)
                    : canSellerPrice(variant, list.ownerSellerId, listedBySeller.has(String(id))));
            if (!allowed) {
                throw new UserInputError('error.price-list-entry-variant-not-allowed', {
                    productVariantId: id,
                });
            }
        }
    }
}

/**
 * A Seller's list prices the variants of the Seller's offers: those of its own Products and of
 * global Products, and any other variant the Seller has a Listing of. Never the variants of another
 * Seller's Products.
 */
function canSellerPrice(
    variant: { ownerStoreId: ID | null; ownerSellerId: ID | null },
    sellerId: ID,
    hasListing: boolean,
): boolean {
    if (variant.ownerSellerId != null) {
        return idsAreEqual(variant.ownerSellerId, sellerId);
    }
    return variant.ownerStoreId == null || hasListing;
}

function isGlobalList(list: { ownerStoreId: ID | null; ownerSellerId: ID | null }): boolean {
    return list.ownerStoreId == null && list.ownerSellerId == null;
}

function toTargets(inputs: PriceListTargetInput[]): PriceListTarget[] {
    return inputs.map(
        input =>
            new PriceListTarget({
                type: input.type,
                targetId: input.targetId == null ? '' : String(input.targetId),
            }),
    );
}

/** Keeps the rows of targets which stay, so that only the changed ones are written. */
function mergeTargets(current: PriceListTarget[], next: PriceListTarget[]): PriceListTarget[] {
    return next.map(
        target => current.find(c => c.type === target.type && c.targetId === target.targetId) ?? target,
    );
}

function entryKey(productVariantId: ID, minQuantity: number): string {
    return `${String(productVariantId)}:${minQuantity}`;
}

function deduplicateIds(ids: ID[]): ID[] {
    const seen = new Set<string>();
    const result: ID[] = [];
    for (const id of ids) {
        const key = String(id);
        if (!seen.has(key)) {
            seen.add(key);
            result.push(id);
        }
    }
    return result;
}

function chunkArray<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
        chunks.push(items.slice(i, i + size));
    }
    return chunks;
}

/**
 * Returns the embedded `customFields` columns on `PriceListEntry` that are not relation join
 * columns (relation custom fields are resolved and persisted by `CustomFieldRelationService`).
 */
function getScalarCustomFieldColumns(
    repository: Repository<PriceListEntry>,
): Array<{ propertyName: string }> {
    const metadata = repository.metadata;
    if (!metadata) {
        return [];
    }
    const relationJoinDbNames = new Set(
        metadata.relations
            .filter(r => r.propertyPath.startsWith('customFields.'))
            .flatMap(r => r.joinColumns.map(jc => jc.databaseName)),
    );
    return metadata.columns.filter(
        col =>
            col.embeddedMetadata?.propertyName === 'customFields' &&
            !relationJoinDbNames.has(col.databaseName),
    );
}

function mergeScalarCustomFields(
    scalarColumns: Array<{ propertyName: string }>,
    existingCf: Record<string, any> | undefined,
    inputCf: Record<string, any> | undefined,
): Record<string, any> | undefined {
    const merged: Record<string, any> = {};
    let hasValue = false;
    for (const col of scalarColumns) {
        const prop = col.propertyName;
        if (inputCf && Object.prototype.hasOwnProperty.call(inputCf, prop) && inputCf[prop] !== undefined) {
            merged[prop] = inputCf[prop];
            hasValue = true;
        } else if (existingCf && Object.prototype.hasOwnProperty.call(existingCf, prop)) {
            merged[prop] = existingCf[prop];
            hasValue = true;
        }
    }
    return hasValue ? merged : undefined;
}
