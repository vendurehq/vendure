import { Injectable } from '@nestjs/common';
import {
    CreateSellerInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    SellerTaxOriginInput,
    SellerTranslationInput,
    UpdateSellerInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import DataLoader from 'dataloader';
import { Brackets, In } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { EntityNotFoundError, ForbiddenError, UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { Translated, Translation } from '../../common/types/locale-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import type { TaxOrigin } from '../../config/tax/tax-zone-strategy';
import { findTablesOwnedBy } from '../../connection/owner-metadata';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Channel } from '../../entity/channel/channel.entity';
import { Listing } from '../../entity/listing/listing.entity';
import { Country } from '../../entity/region/country.entity';
import { Role } from '../../entity/role/role.entity';
import { SellerTaxOrigin } from '../../entity/seller/seller-tax-origin.entity';
import { SellerTranslation } from '../../entity/seller/seller-translation.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { EventBus, SellerEvent } from '../../event-bus/index';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import { canAccessStore } from '../helpers/utils/store-of-input';

import { MarketService } from './market.service';

import { RoleAssignmentService } from './role-assignment.service';
import { RoleService } from './role.service';

/**
 * @description
 * Contains methods relating to {@link Seller} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class SellerService {
    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private eventBus: EventBus,
        private customFieldRelationService: CustomFieldRelationService,
        private translatableSaver: TranslatableSaver,
        private translator: TranslatorService,
        private requestCache: RequestContextCacheService,
        private marketService: MarketService,
        private roleAssignmentService: RoleAssignmentService,
        private roleService: RoleService,
    ) {}

    async initSellers() {
        await this.ensureDefaultSellerExists();
    }

    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<Seller>,
    ): Promise<PaginatedList<Translated<Seller>>> {
        return this.listQueryBuilder
            .build(Seller, options, { ctx })
            .getManyAndCount()
            .then(([items, totalItems]) => ({
                items: items.map(seller => this.translator.translate(seller, ctx)),
                totalItems,
            }));
    }

    /**
     * @description
     * Lists the Sellers the active user may see: every Seller for a user who holds one of the
     * `permissions` globally, and otherwise the Sellers they hold one for, and those of the
     * Channels whose Store they hold one on. The totals and the pagination count only the
     * visible rows. A context with no active user is not restricted.
     *
     * @since 4.0.0
     */
    async findAllVisible(
        ctx: RequestContext,
        options: ListQueryOptions<Seller> | undefined,
        permissions: Permission[],
    ): Promise<PaginatedList<Translated<Seller>>> {
        const qb = this.listQueryBuilder.build(Seller, options, { ctx });
        const visible = await this.roleService.getActiveUserVisibleScopes(ctx, permissions);
        if (visible && !visible.all) {
            qb.andWhere(
                new Brackets(visibleQb => {
                    visibleQb.where('1 = 0');
                    if (visible.sellerIds.length) {
                        visibleQb.orWhere(`${qb.alias}.id IN (:...visibleSellerIds)`, {
                            visibleSellerIds: visible.sellerIds,
                        });
                    }
                    if (visible.storeIds.length) {
                        // A Store has the id of its Channel, which names the Seller
                        visibleQb.orWhere(
                            `${qb.alias}.id IN ${qb
                                .subQuery()
                                .select('visibleChannel.sellerId')
                                .from(Channel, 'visibleChannel')
                                .where('visibleChannel.id IN (:...visibleStoreIds)')
                                .getQuery()}`,
                            { visibleStoreIds: visible.storeIds },
                        );
                    }
                }),
            );
        }
        const [items, totalItems] = await qb.getManyAndCount();
        return { items: items.map(seller => this.translator.translate(seller, ctx)), totalItems };
    }

    /**
     * @description
     * Returns the Seller with the given id if visible in the current context.
     *
     * On the Admin API (or when `options.permissions` is specified), visibility follows the same
     * scope rules as {@link findAllVisible}: global permission, permission on the Seller itself,
     * or permission on a Store whose Channel names the Seller. Pass `{ includeListedStores: true }`
     * for entity field resolvers (such as `Listing.seller` and `Order.seller`) or Store-scoped
     * `taxOrigins` updates where a Store in which the Seller has a Listing may also read the Seller.
     */
    async findOne(
        ctx: RequestContext,
        sellerId: ID,
        options?: { permissions?: Permission[]; includeListedStores?: boolean },
    ): Promise<Translated<Seller> | undefined> {
        // A Seller context reads only its own Seller
        if (ctx.isSellerContext && !idsAreEqual(ctx.sellerId, sellerId)) {
            return undefined;
        }
        const permissions = options?.permissions;
        const includeListedStores = options?.includeListedStores ?? false;
        if (
            (permissions || ctx.apiType === 'admin') &&
            ctx.activeUserId != null &&
            !(await this.isVisibleTo(ctx, sellerId, permissions, includeListedStores))
        ) {
            return undefined;
        }
        return this.connection
            .getRepository(ctx, Seller)
            .findOne({ where: { id: sellerId } })
            .then(seller => (seller ? this.translator.translate(seller, ctx) : undefined));
    }

    async create(ctx: RequestContext, input: CreateSellerInput): Promise<Translated<Seller>> {
        const { taxOrigins, countryCode, ...rest } = input;
        const validCountryCode = (await this.validCountryCode(ctx, countryCode)) ?? null;
        const seller = await this.translatableSaver.create({
            ctx,
            input: { ...rest, translations: this.withoutBlankTranslations(input.translations) },
            entityType: Seller,
            translationType: SellerTranslation,
            beforeSave: s => {
                s.countryCode = validCountryCode;
            },
        });
        await this.setTaxOrigins(ctx, seller.id, taxOrigins);
        const createdSeller = await assertFound(this.findOne(ctx, seller.id));
        await this.customFieldRelationService.updateRelations(ctx, Seller, input, createdSeller);
        await this.eventBus.publish(new SellerEvent(ctx, createdSeller, 'created', input));
        return createdSeller;
    }

    async update(ctx: RequestContext, input: UpdateSellerInput): Promise<Translated<Seller>> {
        await this.assertCanUpdate(ctx, input.id, input);
        const existing = await this.connection.getEntityOrThrow(ctx, Seller, input.id);
        const { taxOrigins, countryCode, ...rest } = input;
        const validCountryCode = await this.validCountryCode(ctx, countryCode);
        const seller = await this.translatableSaver.update({
            ctx,
            input: {
                ...rest,
                translations: this.withoutBlankTranslations(input.translations, existing.translations),
            },
            entityType: Seller,
            translationType: SellerTranslation,
            beforeSave: s => {
                if (validCountryCode !== undefined) {
                    s.countryCode = validCountryCode;
                }
            },
        });
        await this.setTaxOrigins(ctx, seller.id, taxOrigins);
        this.getTaxOriginsLoader(ctx).clear(seller.id);
        this.getTaxOriginCountryCodeLoader(ctx, ctx.market?.id).clear(seller.id);
        const updatedSeller = await assertFound(this.findOne(ctx, seller.id, { includeListedStores: true }));
        await this.customFieldRelationService.updateRelations(ctx, Seller, input, updatedSeller);
        await this.eventBus.publish(new SellerEvent(ctx, updatedSeller, 'updated', input));
        return updatedSeller;
    }

    /**
     * Whether the Seller is within the active user's visible scopes for the given permissions.
     * Matches `findAllVisible()`: global permission, permission on the Seller itself, or
     * permission on a Store whose Channel names the Seller. When `includeListedStores` is true
     * (used by entity field resolvers such as `Listing.seller` and `Order.seller`, and for
     * Store-scoped `taxOrigins` updates), a Store where the Seller has a Listing also counts.
     */
    private async isVisibleTo(
        ctx: RequestContext,
        sellerId: ID,
        permissions: Permission[] | undefined,
        includeListedStores: boolean,
    ): Promise<boolean> {
        const visible = await this.roleService.getActiveUserVisibleScopes(ctx, permissions);
        if (!visible || visible.all) {
            return true;
        }
        if (visible.sellerIds.some(id => idsAreEqual(id, sellerId))) {
            return true;
        }
        if (visible.storeIds.length) {
            const onChannel = await this.connection.getRepository(ctx, Channel).exists({
                where: { id: In(visible.storeIds), sellerId },
            });
            if (onChannel) {
                return true;
            }
            if (includeListedStores) {
                return this.connection.getRepository(ctx, Listing).exists({
                    where: { storeId: In(visible.storeIds), sellerId },
                });
            }
        }
        return false;
    }

    /**
     * Enforces scope editability upfront before updating a Seller:
     * - A Seller context may only edit its own Seller.
     * - Base fields (`name`, `countryCode`, `translations`, `customFields`) require `UpdateSeller`
     *   globally, for that Seller, or on a Store whose Channel names that Seller.
     * - A `taxOrigins`-only update may also be performed by a Store admin of a Store where the
     *   Seller sells (has a Listing); `setTaxOrigins()` restricts each Market to that Store.
     */
    private async assertCanUpdate(
        ctx: RequestContext,
        sellerId: ID,
        input: UpdateSellerInput,
    ): Promise<void> {
        if (ctx.activeUserId == null) {
            return;
        }
        if (ctx.isSellerContext) {
            if (!idsAreEqual(ctx.sellerId, sellerId)) {
                throw new ForbiddenError();
            }
            return;
        }
        const updatesBaseFields =
            input.name !== undefined ||
            input.countryCode !== undefined ||
            input.translations !== undefined ||
            input.customFields !== undefined;
        const allowed = await this.isVisibleTo(ctx, sellerId, [Permission.UpdateSeller], !updatesBaseFields);
        if (!allowed) {
            throw new ForbiddenError();
        }
    }

    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const seller = await this.connection.getEntityOrThrow(ctx, Seller, id);
        // The owner foreign keys use NO ACTION, so a Seller which still owns entities cannot be
        // deleted. Its Roles are deleted with it, below.
        const ownedTables = await findTablesOwnedBy(
            this.connection.getRepository(ctx, Seller).manager,
            { kind: 'seller', sellerId: id },
            [Role],
        );
        if (ownedTables.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('error.cannot-delete-owner-of-entities', {
                    ownerType: 'Seller',
                    tables: ownedTables.join(', '),
                }),
            };
        }
        // Listing.seller uses RESTRICT and Channel.seller uses NO ACTION, so a Seller still
        // referenced by either cannot be deleted. Query through the transaction manager (like
        // findTablesOwnedBy) so any ctx-scoped access control cannot hide referencing rows.
        const manager = this.connection.getRepository(ctx, Seller).manager;
        const referencingTables: string[] = [];
        for (const entity of [Listing, Channel]) {
            const repository = manager.getRepository(entity);
            if (await repository.exists({ where: { sellerId: id } })) {
                referencingTables.push(repository.metadata.tableName);
            }
        }
        if (referencingTables.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.cannot-delete-seller-with-references', {
                    tables: referencingTables.join(', '),
                }),
            };
        }
        // The assignment and Role foreign keys use NO ACTION, so they go first, each with its event
        await this.roleAssignmentService.removeAllAssignmentsOnScope(ctx, { sellerId: id });
        await this.roleService.deleteRolesOwnedBySeller(ctx, id);
        await this.connection.getRepository(ctx, Seller).remove(seller);
        const deletedSeller = new Seller(seller);
        await this.eventBus.publish(new SellerEvent(ctx, deletedSeller, 'deleted', id));
        return {
            result: DeletionResult.DELETED,
        };
    }

    /**
     * @description
     * The tax origins of the Seller in single Markets, with their Market joined. A context of a
     * Store gets those of its own Markets only, and a global context those of every Market.
     *
     * @since 4.0.0
     */
    async getTaxOrigins(ctx: RequestContext, sellerId: ID): Promise<SellerTaxOrigin[]> {
        return this.getTaxOriginsLoader(ctx).load(sellerId);
    }

    /**
     * @description
     * The country the Seller's goods are taxed from in the Market of the context: the Seller's
     * {@link SellerTaxOrigin} for that Market, otherwise its own `countryCode`. `undefined`
     * when the Seller has neither. It is cached and batched for the request.
     *
     * @since 4.0.0
     */
    async getTaxOriginCountryCode(ctx: RequestContext, sellerId: ID): Promise<string | undefined> {
        return this.getTaxOriginCountryCodeLoader(ctx, ctx.market?.id).load(sellerId);
    }

    /**
     * @description
     * The {@link TaxOrigin} of the Seller in the Market of the context, which the
     * {@link TaxZoneStrategy} and the ShippingCalculator of a Seller's ShippingMethod get: the
     * Seller's id and its country from `getTaxOriginCountryCode()`.
     *
     * @since 4.0.0
     */
    async getTaxOrigin(ctx: RequestContext, sellerId: ID): Promise<TaxOrigin> {
        return { sellerId, countryCode: await this.getTaxOriginCountryCode(ctx, sellerId) };
    }

    private getTaxOriginsLoader(ctx: RequestContext): DataLoader<ID, SellerTaxOrigin[], string> {
        return this.requestCache.get(
            ctx,
            'SellerService.taxOriginsLoader',
            () =>
                new DataLoader<ID, SellerTaxOrigin[], string>(
                    async sellerIds => {
                        const origins = await this.connection.getRepository(ctx, SellerTaxOrigin).find({
                            where: { sellerId: In([...sellerIds]) },
                            relations: { market: true },
                            order: { id: 'ASC' },
                        });
                        const bySeller = new Map<string, SellerTaxOrigin[]>();
                        for (const origin of origins) {
                            if (!canAccessStore(ctx, origin.market.storeId)) {
                                continue;
                            }
                            const key = String(origin.sellerId);
                            const list = bySeller.get(key) ?? [];
                            list.push(origin);
                            bySeller.set(key, list);
                        }
                        return sellerIds.map(id => bySeller.get(String(id)) ?? []);
                    },
                    { maxBatchSize: 500, cacheKeyFn: String },
                ),
        );
    }

    private getTaxOriginCountryCodeLoader(
        ctx: RequestContext,
        marketId: ID | undefined,
    ): DataLoader<ID, string | undefined, string> {
        return this.requestCache.get(
            ctx,
            taxOriginLoaderCacheKey(marketId),
            () =>
                new DataLoader<ID, string | undefined, string>(
                    async sellerIds => {
                        const overridesBySeller = new Map<string, string>();
                        if (marketId != null) {
                            const overrides = await this.connection.getRepository(ctx, SellerTaxOrigin).find({
                                where: { sellerId: In([...sellerIds]), marketId },
                                select: { sellerId: true, countryCode: true },
                            });
                            for (const override of overrides) {
                                overridesBySeller.set(String(override.sellerId), override.countryCode);
                            }
                        }
                        const missingSellerIds = sellerIds.filter(id => !overridesBySeller.has(String(id)));
                        const sellersById = new Map<string, string>();
                        if (missingSellerIds.length > 0) {
                            const sellers = await this.connection.getRepository(ctx, Seller).find({
                                where: { id: In(missingSellerIds) },
                                select: { id: true, countryCode: true },
                            });
                            for (const seller of sellers) {
                                if (seller.countryCode != null) {
                                    sellersById.set(String(seller.id), seller.countryCode);
                                }
                            }
                        }
                        return sellerIds.map(
                            id => overridesBySeller.get(String(id)) ?? sellersById.get(String(id)),
                        );
                    },
                    { maxBatchSize: 500, cacheKeyFn: String },
                ),
        );
    }

    /**
     * Sets or removes the tax origins of the given Markets. A Market may appear once, and must be
     * one that the context can access, as `MarketService.findOne()` gives it.
     */
    private async setTaxOrigins(
        ctx: RequestContext,
        sellerId: ID,
        inputs: SellerTaxOriginInput[] | null | undefined,
    ) {
        const repository = this.connection.getRepository(ctx, SellerTaxOrigin);
        const seen = new Set<string>();
        for (const input of inputs ?? []) {
            const market = await this.marketService.findOne(ctx, input.marketId);
            if (!market) {
                throw new EntityNotFoundError('Market', input.marketId);
            }
            if (seen.has(String(market.id))) {
                throw new UserInputError('error.seller-tax-origin-market-repeated', { marketId: market.id });
            }
            seen.add(String(market.id));
            const countryCode = await this.validCountryCode(ctx, input.countryCode);
            const existing = await repository.findOne({ where: { sellerId, marketId: market.id } });
            if (!countryCode) {
                if (existing) {
                    await repository.remove(existing);
                }
            } else {
                await repository.save(
                    existing
                        ? Object.assign(existing, { countryCode })
                        : new SellerTaxOrigin({ sellerId, marketId: market.id, countryCode }),
                );
            }
        }
    }

    /**
     * A country code is stored with no foreign key, so it is checked to be the code of a Country.
     * `null` or an empty string clears it, and `undefined` leaves it unchanged.
     */
    private async validCountryCode(
        ctx: RequestContext,
        countryCode?: string | null,
    ): Promise<string | null | undefined> {
        if (countryCode === undefined) {
            return undefined;
        }
        if (!countryCode) {
            return null;
        }
        const country = await this.connection
            .getRepository(ctx, Country)
            .findOne({ where: { code: countryCode } });
        if (!country) {
            throw new UserInputError('error.country-code-not-valid', { countryCode });
        }
        return countryCode;
    }

    // Needed only because a SellerTranslation holds nothing but custom field values for now. A row with
    // none of them set says nothing, and both admin UIs submit such rows anyway. A language which
    // already has a row is kept even when every value is blank, because clearing them is how a
    // localized value gets removed. Matching on languageCode rather than on the input id is what
    // TranslationDiffer itself matches on, so a client which omits the id still clears the value.
    private withoutBlankTranslations(
        translations: SellerTranslationInput[] | null | undefined,
        existing: Array<Translation<Seller>> = [],
    ) {
        const isSet = (value: unknown) =>
            value != null && value !== '' && !(Array.isArray(value) && !value.length);
        return translations?.filter(
            t =>
                existing.some(e => e.languageCode === t.languageCode) ||
                Object.values(t.customFields ?? {}).some(isSet),
        );
    }

    private async ensureDefaultSellerExists() {
        const sellers = await this.connection.rawConnection.getRepository(Seller).find();
        if (sellers.length === 0) {
            await this.connection.rawConnection.getRepository(Seller).save(
                new Seller({
                    name: 'Default Seller',
                }),
            );
        }
    }
}

function taxOriginLoaderCacheKey(marketId: ID | undefined) {
    return `SellerTaxOriginLoader:${String(marketId ?? '')}`;
}
