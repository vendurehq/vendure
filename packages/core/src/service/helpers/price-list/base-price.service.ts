import { Injectable } from '@nestjs/common';
import { CurrencyCode, PriceListEntryType } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { CustomFieldsObject, ID } from '@vendure/common/lib/shared-types';
import { Brackets, In, IsNull } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { ForbiddenError, UserInputError } from '../../../common/error/errors';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceListTarget } from '../../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Store } from '../../../entity/store/store.entity';
import { EventBus } from '../../../event-bus/event-bus';
import { PriceListEntryEvent } from '../../../event-bus/events/price-list-entry-event';
import { CustomFieldRelationService } from '../custom-field-relation/custom-field-relation.service';

import { canActForSeller } from '../seller-access/seller-access';
import { isWriteConflict } from '../store-mirror/store-mirror';

import { globalDefaultPriceListCode, isGlobalDefaultPriceList } from './global-default-price-list';

/**
 * @description
 * A base price of a ProductVariant: its entry at quantity 1 in a base list, which the Admin API
 * shows as a `ProductVariantPrice`.
 *
 * @internal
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
 *   no Markets, and with the `pricesIncludeTax` of the default Store's default Market. A Store's Product is priced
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
     * Sets the base price of the variant in a currency, by default the currency of the context. With
     * `storeId`, the price is set in that Store's base list, otherwise in the lists of the context.
     */
    async setPrice(
        ctx: RequestContext,
        productVariantId: ID,
        input: { price: number; currencyCode?: CurrencyCode; customFields?: CustomFieldsObject },
        storeId?: ID,
    ): Promise<PriceListEntry> {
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
     */
    async getPrices(ctx: RequestContext, productVariantIds: ID[]): Promise<Map<string, BasePrice[]>> {
        const result = new Map<string, BasePrice[]>(productVariantIds.map(id => [String(id), []]));
        if (!productVariantIds.length) {
            return result;
        }
        const qb = this.connection
            .getRepository(ctx, PriceListEntry)
            .createQueryBuilder('entry')
            .innerJoinAndSelect('entry.priceList', 'list')
            .where('entry.productVariantId IN (:...productVariantIds)', { productVariantIds })
            .andWhere('entry.minQuantity = 1')
            .andWhere('entry.type = :fixed', { fixed: PriceListEntryType.FIXED_PRICE });
        if (ctx.isGlobal) {
            // A global Product's prices are the global default lists', a Store Product's its owner's,
            // and a Seller's Product's its Seller's base lists
            qb.innerJoin('entry.productVariant', 'variant')
                .innerJoin('variant.product', 'product')
                .andWhere(
                    new Brackets(where =>
                        where
                            .where(
                                'list.ownerStoreId IS NULL AND list.ownerSellerId IS NULL AND list.isBase = :no AND list.code LIKE :defaultCode',
                                { no: false, defaultCode: 'default-%' },
                            )
                            .orWhere('list.isBase = :yes AND list.ownerStoreId = product.ownerStoreId', {
                                yes: true,
                            })
                            .orWhere('list.isBase = :yes AND list.ownerSellerId = product.ownerSellerId'),
                    ),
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
            if (
                entry.priceList.ownerStoreId == null &&
                entry.priceList.ownerSellerId == null &&
                !isGlobalDefaultPriceList(entry.priceList)
            ) {
                continue;
            }
            result.get(String(entry.productVariantId))?.push({
                productVariantId: entry.productVariantId,
                currencyCode: entry.priceList.currencyCode,
                price: entry.price as number,
                customFields: entry.customFields,
                entry,
            });
        }
        return result;
    }

    private async deleteEntries(ctx: RequestContext, list: PriceList, productVariantIds: ID[]) {
        const repository = this.connection.getRepository(ctx, PriceListEntry);
        const entries = await repository.find({
            where: { priceListId: list.id, productVariantId: In(productVariantIds), minQuantity: 1 },
        });
        if (!entries.length) {
            return;
        }
        const deleted = entries.map(e => new PriceListEntry(e));
        await repository.remove(entries);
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
     * The tax basis of a new global default list: the `pricesIncludeTax` of the default Market of
     * the default Store, as for the other global default lists. `undefined` if no Market sells in
     * the currency.
     */
    private async globalListPricesIncludeTax(
        ctx: RequestContext,
        currencyCode: CurrencyCode,
    ): Promise<boolean | undefined> {
        const inCurrency = await this.connection.getRepository(ctx, Market).findOne({
            where: { currencyCode },
            order: { id: 'ASC' },
            select: { id: true, pricesIncludeTax: true },
        });
        if (!inCurrency) {
            return undefined;
        }
        const defaultStore = await this.connection.getRepository(ctx, Store).findOne({
            where: { code: DEFAULT_CHANNEL_CODE },
            relations: { defaultMarket: true },
        });
        return defaultStore?.defaultMarket?.pricesIncludeTax ?? inCurrency.pricesIncludeTax;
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
        const list = new PriceList({
            ownerStoreId: null,
            ownerSellerId: null,
            name: `Default prices (${currencyCode})`,
            code: globalDefaultPriceListCode(currencyCode),
            currencyCode,
            pricesIncludeTax,
            priority: 0,
            validFrom: null,
            validUntil: null,
            enabled: true,
            isBase: false,
            percentageAdjustment: null,
            markets: [],
            targets: [new PriceListTarget({ type: PUBLIC_BUYER_TARGET_TYPE, targetId: '' })],
        });
        // Two first writes can race: the loser's insert breaks the unique code, so it reads the
        // winner's list. The insert runs in a savepoint, so that the transaction survives it.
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
