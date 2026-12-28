import { Injectable } from '@nestjs/common';
import { CurrencyCode, PriceListEntryType } from '@vendure/common/lib/generated-types';
import { CustomFieldsObject, ID } from '@vendure/common/lib/shared-types';
import { chunk } from '@vendure/common/lib/shared-utils';
import { In, IsNull, ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { ForbiddenError, UserInputError } from '../../../common/error/errors';
import { isWriteConflict } from '../../../connection/db-errors';
import { IN_LIST_CHUNK_SIZE } from '../../../connection/in-list-chunk-size';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { EventBus } from '../../../event-bus/event-bus';
import { PriceListEntryEvent } from '../../../event-bus/events/price-list-entry-event';
import { CustomFieldRelationService } from '../custom-field-relation/custom-field-relation.service';
import { canActForSeller } from '../seller-access/seller-access';

import { newGlobalDefaultPriceList } from './base-price-lists';
import {
    GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX,
    globalDefaultPriceListCode,
    isGlobalDefaultPriceList,
} from './global-default-price-list';

/**
 * @description
 * A base price of a ProductVariant: its entry at quantity 1 in a base list, which the Admin API
 * shows as a `ProductVariantPrice`. {@link ProductVariantService}`.getProductVariantPrices()`
 * returns them.
 *
 * @docsCategory products & stock
 * @since 4.0.0
 */
export interface BasePrice {
    productVariantId: ID;
    currencyCode: CurrencyCode;
    price: number;
    customFields: CustomFieldsObject;
    entry: PriceListEntry;
}

/**
 * @description
 * Where the base prices of a variant are written: the base lists of a Store, the global default
 * lists (`storeId: null`), or the base lists of a Seller (`sellerId`).
 *
 * @internal
 */
export type PriceOwner = { storeId: ID | null; sellerId?: ID | null };

/**
 * @description
 * Reads and writes the base prices of ProductVariants: the entries at quantity 1 of the lists that
 * the plain `price` and the `prices` inputs of the Admin API write to.
 *
 * * In a Store, those are the Store's base lists, one per currency.
 * * In a global context, a global Product's prices are the global default lists, one per currency
 *   with the code `default-<currency>`. Each is created on its first write: public, priority 0, with
 *   no Markets, and with the `pricesIncludeTax` of the oldest Market which sells in the currency. A Store's Product is priced
 *   in its owner Store's base lists, since global lists don't apply to it.
 *
 * Each write publishes a {@link PriceListEntryEvent}.
 *
 * @internal
 */
@Injectable()
export class BasePriceService {
    constructor(
        private connection: TransactionalConnection,
        private eventBus: EventBus,
        private customFieldRelationService: CustomFieldRelationService,
    ) {}

    /**
     * @description
     * Sets the base price of the variant in a currency, by default the currency of the context. A
     * global context without a Store has none, and refuses a price without a currency. With
     * `storeId`, the price is set in that Store's base list, otherwise in the lists of the context.
     */
    async setPrice(
        ctx: RequestContext,
        productVariantId: ID,
        input: { price: number; currencyCode?: CurrencyCode; customFields?: CustomFieldsObject },
        storeId?: ID,
    ): Promise<PriceListEntry> {
        if (input.currencyCode == null && !ctx.currencyCode && ctx.isGlobal && !ctx.store) {
            throw new UserInputError('error.global-price-needs-currency-code');
        }
        const currencyCode = input.currencyCode ?? ctx.requireCurrencyCode();
        const owner = storeId != null ? { storeId } : await this.getPriceOwner(ctx, productVariantId);
        const list = await this.getWritableList(ctx, owner, currencyCode);
        const saved = await this.upsertBaseEntry(ctx, list, productVariantId, input);
        await this.eventBus.publish(new PriceListEntryEvent(ctx, list, [saved], 'upserted'));
        return saved;
    }

    /**
     * @description
     * Writes the variant's fixed price at quantity 1 in the list, with its custom fields, and
     * publishes no event. `isNew` skips the lookup of an existing entry, for a variant just created.
     */
    async upsertBaseEntry(
        ctx: RequestContext,
        list: PriceList,
        productVariantId: ID,
        input: { price: number; customFields?: CustomFieldsObject },
        isNew = false,
    ): Promise<PriceListEntry> {
        const repository = this.connection.getRepository(ctx, PriceListEntry);
        const where = { priceListId: list.id, productVariantId, minQuantity: 1 };
        const entry = (isNew ? null : await repository.findOne({ where })) ?? new PriceListEntry(where);
        entry.type = PriceListEntryType.FIXED_PRICE;
        entry.price = input.price;
        entry.percentage = null;
        if (input.customFields) {
            entry.customFields = { ...entry.customFields, ...input.customFields };
        }
        const saved = await repository.save(entry);
        if (input.customFields) {
            await this.customFieldRelationService.updateRelations(
                ctx,
                PriceListEntry,
                { customFields: input.customFields },
                saved,
            );
        }
        return saved;
    }

    /**
     * @description
     * Deletes the base price of the variant in the currency, in the lists of the context.
     */
    async deletePrice(ctx: RequestContext, productVariantId: ID, currencyCode: CurrencyCode): Promise<void> {
        const owner = await this.getPriceOwner(ctx, productVariantId);
        const list = await this.findList(ctx, owner, currencyCode);
        if (list) {
            await this.deleteEntries(ctx, list, [productVariantId]);
        }
    }

    /**
     * @description
     * Deletes the variants' base prices in every currency of the Store.
     */
    async deleteStorePrices(ctx: RequestContext, productVariantIds: ID[], storeId: ID): Promise<void> {
        if (!productVariantIds.length) {
            return;
        }
        const lists = await this.connection
            .getRepository(ctx, PriceList)
            .find({ where: { isBase: true, ownerStoreId: storeId, ownerSellerId: IsNull() } });
        for (const list of lists) {
            await this.deleteEntries(ctx, list, productVariantIds);
        }
    }

    /**
     * @description
     * The base prices of the variants in the lists of the context, in every currency, in one query.
     * With `withGlobalDefaults`, a Store context also reads the global default lists for the
     * variants of global Products, in the currencies for which the Store's base list has no price:
     * the prices which the Store's catalog falls back to. With `withStorePrices`, a global context
     * also reads the base lists of every Store, so a currency can have several prices.
     */
    async getPrices(
        ctx: RequestContext,
        productVariantIds: ID[],
        options: { withGlobalDefaults?: boolean; withStorePrices?: boolean } = {},
    ): Promise<Map<string, BasePrice[]>> {
        const result = new Map<string, BasePrice[]>(productVariantIds.map(id => [String(id), []]));
        if (!productVariantIds.length) {
            return result;
        }
        const chunkSize = IN_LIST_CHUNK_SIZE;
        for (const idChunk of chunk(productVariantIds, chunkSize)) {
            const qb = this.connection
                .getRepository(ctx, PriceListEntry)
                .createQueryBuilder('entry')
                .innerJoinAndSelect('entry.priceList', 'list')
                .where('entry.productVariantId IN (:...productVariantIds)', { productVariantIds: idChunk })
                .andWhere('entry.minQuantity = 1')
                .andWhere('entry.type = :fixed', { fixed: PriceListEntryType.FIXED_PRICE });
            if (ctx.isGlobal) {
                // The candidate lists first, so that the entries are read from these lists only: those of
                // the owners of the variants' Products, or with `withStorePrices` those of every Store,
                // and not every list which prices the variants
                const owners = (column: string) =>
                    qb
                        .subQuery()
                        .select(`ownerProduct.${column}`)
                        .from(ProductVariant, 'ownerVariant')
                        .innerJoin('ownerVariant.product', 'ownerProduct')
                        .where('ownerVariant.id IN (:...productVariantIds)')
                        .getQuery();
                const candidateLists = qb
                    .subQuery()
                    .select('candidate.id')
                    .from(PriceList, 'candidate')
                    .where(
                        baseListCondition(qb, 'candidate', {
                            ownerStore: options.withStorePrices
                                ? 'IS NOT NULL'
                                : `IN ${owners('ownerStoreId')}`,
                            ownerSeller: `IN ${owners('ownerSellerId')}`,
                        }),
                    )
                    .getQuery();
                // A global Product's prices are the global default lists', a Store Product's its owner's,
                // and a Seller's Product's its Seller's base lists
                qb.andWhere(`entry.priceListId IN ${candidateLists}`)
                    .innerJoin('entry.productVariant', 'variant')
                    .innerJoin('variant.product', 'product')
                    .andWhere(
                        baseListCondition(qb, 'list', {
                            ownerStore: options.withStorePrices ? 'IS NOT NULL' : '= product.ownerStoreId',
                            ownerSeller: '= product.ownerSellerId',
                        }),
                    );
            } else if (ctx.isSellerContext) {
                // A Seller context reads only the Seller's own Products, priced by the Seller's base lists
                qb.andWhere(
                    'list.ownerStoreId IS NULL AND list.isBase = :yes AND list.ownerSellerId = :sellerId',
                    { yes: true, sellerId: ctx.sellerId },
                );
            } else if (options.withGlobalDefaults) {
                qb.innerJoin('entry.productVariant', 'variant')
                    .innerJoin('variant.product', 'product')
                    .andWhere(
                        '((list.ownerSellerId IS NULL AND list.isBase = :yes AND list.ownerStoreId = :storeId) OR ' +
                            '(product.ownerStoreId IS NULL AND product.ownerSellerId IS NULL AND ' +
                            'list.ownerStoreId IS NULL AND list.ownerSellerId IS NULL AND list.isBase = :no AND ' +
                            'list.code LIKE :defaultCode))',
                        {
                            yes: true,
                            no: false,
                            storeId: ctx.storeId,
                            defaultCode: `${GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX}%`,
                        },
                    );
            } else {
                qb.andWhere(
                    'list.ownerSellerId IS NULL AND list.isBase = :yes AND list.ownerStoreId = :storeId',
                    {
                        yes: true,
                        storeId: ctx.storeId,
                    },
                );
            }
            const entries = await qb.orderBy('entry.id', 'ASC').getMany();
            for (const entry of entries) {
                // The query matches the global default lists by their code prefix, this by the whole code
                if (
                    entry.priceList.ownerStoreId == null &&
                    entry.priceList.ownerSellerId == null &&
                    !isGlobalDefaultPriceList(entry.priceList)
                ) {
                    continue;
                }
                const prices = result.get(String(entry.productVariantId));
                const sameCurrency = options.withGlobalDefaults
                    ? prices?.findIndex(p => p.currencyCode === entry.priceList.currencyCode)
                    : undefined;
                if (prices && sameCurrency != null && sameCurrency >= 0) {
                    // The Store's own price wins over the global one
                    if (entry.priceList.ownerStoreId == null) {
                        continue;
                    }
                    prices.splice(sameCurrency, 1);
                }
                prices?.push({
                    productVariantId: entry.productVariantId,
                    currencyCode: entry.priceList.currencyCode,
                    price: entry.price as number,
                    customFields: entry.customFields,
                    entry,
                });
            }
        }
        return result;
    }

    private async deleteEntries(ctx: RequestContext, list: PriceList, productVariantIds: ID[]) {
        const repository = this.connection.getRepository(ctx, PriceListEntry);
        const entries: PriceListEntry[] = [];
        const chunkSize = IN_LIST_CHUNK_SIZE;
        for (const idChunk of chunk(productVariantIds, chunkSize)) {
            entries.push(
                ...(await repository.find({
                    where: { priceListId: list.id, productVariantId: In(idChunk), minQuantity: 1 },
                })),
            );
        }
        if (!entries.length) {
            return;
        }
        const deleted = entries.map(e => new PriceListEntry(e));
        for (const entryChunk of chunk(entries, chunkSize)) {
            await repository.remove(entryChunk);
        }
        await this.eventBus.publish(new PriceListEntryEvent(ctx, list, deleted, 'deleted'));
    }

    /**
     * The lists that the context writes the variant's base prices to: the context's, unless its
     * Product is owned by a Store: then the owner's, also in a global context. A Seller's Product is
     * priced in its Seller's base lists only: the shop never sells it, so no Store or global list may
     * price it (RFC 6.4). Only a context which acts for the Seller writes them, so a Store context
     * can't change the price which the Seller sells at in every Store.
     */
    private async getPriceOwner(ctx: RequestContext, productVariantId: ID): Promise<PriceOwner> {
        const variant = await this.connection.getRepository(ctx, ProductVariant).findOne({
            where: { id: productVariantId },
            relations: { product: true },
            select: { id: true, product: { id: true, ownerStoreId: true, ownerSellerId: true } },
            loadEagerRelations: false,
            withDeleted: true,
        });
        const ownerSellerId = variant?.product?.ownerSellerId;
        if (ownerSellerId != null) {
            if (!canActForSeller(ctx, ownerSellerId)) {
                throw new ForbiddenError();
            }
            return { storeId: null, sellerId: ownerSellerId };
        }
        if (!ctx.isGlobal) {
            return { storeId: ctx.storeId };
        }
        return { storeId: variant?.product?.ownerStoreId ?? null };
    }

    private async findList(
        ctx: RequestContext,
        owner: PriceOwner,
        currencyCode: CurrencyCode,
    ): Promise<PriceList | undefined> {
        const repository = this.connection.getRepository(ctx, PriceList);
        if (owner.sellerId != null) {
            const sellerList = await repository.findOne({
                where: { ownerSellerId: owner.sellerId, isBase: true, currencyCode },
            });
            return sellerList ?? undefined;
        }
        const list =
            owner.storeId == null
                ? await repository.findOne({
                      where: {
                          ownerStoreId: IsNull(),
                          ownerSellerId: IsNull(),
                          code: globalDefaultPriceListCode(currencyCode),
                      },
                  })
                : await repository.findOne({
                      where: {
                          ownerStoreId: owner.storeId,
                          ownerSellerId: IsNull(),
                          isBase: true,
                          currencyCode,
                      },
                  });
        return list ?? undefined;
    }

    /**
     * The tax basis of a new global default list: the `pricesIncludeTax` of the oldest Market which
     * sells in the currency, which on a fresh install is the default Market of the first Store.
     * `undefined` if no Market sells in the currency. It is set when the list is created. After
     * that it follows a change of `pricesIncludeTax` on the only Market in the currency (see
     * `followSoleMarketTaxBasis()`), and otherwise changes only by an update of the list.
     */
    private async globalListPricesIncludeTax(
        ctx: RequestContext,
        currencyCode: CurrencyCode,
    ): Promise<boolean | undefined> {
        const oldest = await this.connection.getRepository(ctx, Market).findOne({
            where: { currencyCode },
            order: { createdAt: 'ASC', id: 'ASC' },
            select: { id: true, pricesIncludeTax: true },
        });
        return oldest ? Boolean(oldest.pricesIncludeTax) : undefined;
    }

    /**
     * @description
     * The list that base prices in the currency are written to: the Store's base list, or with a
     * `storeId` of `null` the global default list. A Store's base lists exist for each of its
     * currencies, so a missing one means that the Store doesn't sell in the currency, and this
     * throws. A global default list is created on its first write, for a currency which a Market
     * sells in.
     */
    async getWritableList(
        ctx: RequestContext,
        owner: PriceOwner,
        currencyCode: CurrencyCode,
    ): Promise<PriceList> {
        const existing = await this.findList(ctx, owner, currencyCode);
        if (existing) {
            return existing;
        }
        if (owner.sellerId != null) {
            // A Seller marks its own base list for each currency; none is created for it
            throw new UserInputError('error.seller-base-price-list-missing', { currencyCode });
        }
        // A global list is for a currency which some Market sells in
        const pricesIncludeTax =
            owner.storeId == null ? await this.globalListPricesIncludeTax(ctx, currencyCode) : undefined;
        if (pricesIncludeTax === undefined) {
            throw new UserInputError('error.currency-not-available', { currencyCode });
        }
        const list = newGlobalDefaultPriceList(currencyCode, pricesIncludeTax);
        // Two first writes can race: the loser's insert breaks the unique code, so it reads the
        // winner's list. Inside a transaction the insert runs in a savepoint, and outside one in a
        // transaction of its own, so a failed insert leaves the caller's transaction usable.
        try {
            return await this.connection
                .getRepository(ctx, PriceList)
                .manager.transaction(manager => manager.getRepository(PriceList).save(list));
        } catch (e) {
            const raced = isWriteConflict(e) ? await this.findList(ctx, owner, currencyCode) : undefined;
            if (!raced) {
                throw e;
            }
            return raced;
        }
    }
}

/**
 * Adds the parameters of an SQL condition to the query, and returns the condition: that the
 * {@link PriceList} at `alias` is one that holds base prices in a global context, by the owner rule
 * of {@link BasePriceService}. That is a global default list, or the base list of the Store or the
 * Seller which owns the variant's Product. `ownerStore` and `ownerSeller` complete the comparisons
 * with that owner, such as `= product.ownerStoreId`.
 */
function baseListCondition(
    qb: SelectQueryBuilder<ObjectLiteral>,
    alias: string,
    { ownerStore, ownerSeller }: { ownerStore: string; ownerSeller: string },
): string {
    qb.setParameter('baseListIsBase', true);
    qb.setParameter('baseListIsNotBase', false);
    qb.setParameter('baseListDefaultCode', `${GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX}%`);
    return (
        `((${alias}.ownerStoreId IS NULL AND ${alias}.ownerSellerId IS NULL AND ` +
        `${alias}.isBase = :baseListIsNotBase AND ${alias}.code LIKE :baseListDefaultCode) OR ` +
        `(${alias}.isBase = :baseListIsBase AND ${alias}.ownerStoreId ${ownerStore}) OR ` +
        `(${alias}.isBase = :baseListIsBase AND ${alias}.ownerSellerId ${ownerSeller}))`
    );
}
