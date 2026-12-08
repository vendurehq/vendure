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
import { Brackets } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { EntityNotFoundError, UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { Translated, Translation } from '../../common/types/locale-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { findTablesOwnedBy } from '../../connection/owner-metadata';
import { TransactionalConnection } from '../../connection/transactional-connection';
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
                        visibleQb.orWhere(
                            `${qb.alias}.id IN ${qb
                                .subQuery()
                                .select('visibleListing.sellerId')
                                .from(Listing, 'visibleListing')
                                .where('visibleListing.storeId IN (:...visibleStoreIds)')
                                .andWhere('visibleListing.sellerId IS NOT NULL')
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

    findOne(ctx: RequestContext, sellerId: ID): Promise<Translated<Seller> | undefined> {
        // A Seller context reads only its own Seller
        if (ctx.isSellerContext && !idsAreEqual(ctx.sellerId, sellerId)) {
            return Promise.resolve(undefined);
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
        this.requestCache.set(ctx, taxOriginCacheKey(seller.id, ctx.market?.id), undefined);
        const updatedSeller = await assertFound(this.findOne(ctx, seller.id));
        await this.customFieldRelationService.updateRelations(ctx, Seller, input, updatedSeller);
        await this.eventBus.publish(new SellerEvent(ctx, updatedSeller, 'updated', input));
        return updatedSeller;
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
        const origins = await this.connection.getRepository(ctx, SellerTaxOrigin).find({
            where: { sellerId },
            relations: { market: true },
            order: { id: 'ASC' },
        });
        return origins.filter(origin => canAccessStore(ctx, origin.market.storeId));
    }

    /**
     * @description
     * The country the Seller's goods are taxed from in the Market of the context: the Seller's
     * {@link SellerTaxOrigin} for that Market, otherwise its own `countryCode`. `undefined`
     * when the Seller has neither. It is cached for the request.
     *
     * @since 4.0.0
     */
    async getTaxOriginCountryCode(ctx: RequestContext, sellerId: ID): Promise<string | undefined> {
        const marketId = ctx.market?.id;
        return this.requestCache.get(ctx, taxOriginCacheKey(sellerId, marketId), async () => {
            const override =
                marketId == null
                    ? undefined
                    : await this.connection
                          .getRepository(ctx, SellerTaxOrigin)
                          .findOne({ where: { sellerId, marketId } });
            if (override) {
                return override.countryCode;
            }
            const seller = await this.connection
                .getRepository(ctx, Seller)
                .findOne({ where: { id: sellerId }, select: { id: true, countryCode: true } });
            return seller?.countryCode ?? undefined;
        });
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

function taxOriginCacheKey(sellerId: ID, marketId: ID | undefined) {
    return `SellerTaxOrigin:${String(sellerId)}:${String(marketId ?? '')}`;
}
