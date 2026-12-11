import { Injectable } from '@nestjs/common';
import { LanguageCode } from '@vendure/common/lib/generated-types';
import { normalizeString } from '@vendure/common/lib/normalize-string';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { EntityMetadata, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { UserInputError } from '../../../common/error/errors';
import { getContextDefaultLanguageCode } from '../../../common/language-fallback';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { SlugUniquenessScope } from '../../../config/entity/slug-strategy';
import { readsSellerRowsOnly, restrictToSellerRows } from '../../../connection/seller-read-scope';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import { Store, StoreGlobalCatalog } from '../../../entity/store/store.entity';
import { ChannelService } from '../../services/channel.service';
import { ChannelAssignmentService } from '../channel-assignment/channel-assignment.service';
import { storeCatalogMemberCondition } from '../channel-assignment/store-catalog-membership';
import { getDefaultCreateOwner, OwnerColumnValues } from '../utils/owner-scope';

/**
 * @docsCategory service-helpers
 * @docsPage SlugValidator
 */
export type InputWithSlug = {
    id?: ID | null;
    translations?: Array<{
        id?: ID | null;
        languageCode: LanguageCode;
        slug?: string | null;
    }> | null;
};

/**
 * @docsCategory service-helpers
 * @docsPage SlugValidator
 */
export type TranslationEntity = VendureEntity & {
    id: ID;
    languageCode: LanguageCode;
    slug: string;
    base: any;
};

/**
 * @description
 * Where a slug must be unique. `'global'` means among all entities. Otherwise:
 *
 * - for a global entity (`isGlobalEntity`): among all other global entities, and among the entities
 *   of the Stores which list it, which are those in `storeIds` and every Store whose
 *   `globalCatalog` is `ALL`. The latter are not listed.
 * - for any other entity: among the entities of the Stores in `storeIds`.
 *
 * Stores have the ids of their Channels.
 */
export type SlugScope = { storeIds: ID[]; isGlobalEntity: boolean } | 'global';

/**
 * @description
 * Options for {@link SlugValidator}`.validateSlugs()`.
 *
 * @docsCategory service-helpers
 * @docsPage SlugValidator
 * @since 4.0.0
 */
export interface ValidateSlugsOptions {
    /**
     * @description
     * The slugs were generated, e.g. for a copy, and not typed by a user. A taken one always gets
     * a suffix, and is never rejected.
     */
    generatedSlugs?: boolean;
}

type SlugHolder = { id: ID } & Partial<OwnerColumnValues>;

/**
 * @description
 * Used to validate slugs to ensure they are URL-safe and unique. Designed to be used with translatable
 * entities such as {@link Product} and {@link Collection}.
 *
 * With the default uniqueness scope of `'channel'` (see {@link SlugStrategy}), a slug must be unique (per language)
 * in every Store the entity is in. That includes the global entities which the Store lists without
 * a row, because its `globalCatalog` is `ALL`. If the slug is taken, a suffix is added. The one
 * exception: a global entity whose slug is taken in a Store by an entity owned by that Store (or by
 * a Seller) is rejected with an error which names the Store.
 *
 * Global entities are always unique among themselves. While Channel exists, the default Channel is a
 * special case: every entity is assigned to it, so it does not count as a Store which lists a global
 * entity. A Store-owned entity which is only in the default Channel is checked against every entity.
 *
 * @docsCategory service-helpers
 * @docsWeight 0
 */
@Injectable()
export class SlugValidator {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private channelService: ChannelService,
        private channelAssignmentService: ChannelAssignmentService,
    ) {}

    /**
     * Normalizes the slug to be URL-safe, and ensures it is unique for the given languageCode
     * within the Stores the entity is in. Mutates the input.
     *
     * @param owner The owner of an entity which is being created, if it is not the default owner
     * of the context. The owner of an existing entity is read from the database. Since 4.0.0.
     * @param options Since 4.0.0.
     */
    async validateSlugs<T extends InputWithSlug, E extends TranslationEntity>(
        ctx: RequestContext,
        input: T,
        translationEntity: Type<E>,
        owner?: OwnerColumnValues,
        options: ValidateSlugsOptions = {},
    ): Promise<T> {
        if (!input.translations?.some(t => !!t.slug)) {
            return input;
        }
        const entityOwner = await this.getOwner(ctx, translationEntity, input.id ?? undefined, owner);
        const isGlobalEntity = entityOwner != null && isGlobalOwner(entityOwner);
        const scope = await this.getScope(ctx, translationEntity, input.id ?? undefined, entityOwner);
        const storedSlugs = await this.getStoredSlugs(ctx, translationEntity, input.id ?? undefined);
        for (const t of input.translations) {
            if (t.slug) {
                t.slug = normalizeString(t.slug, '-');
                if (storedSlugs.get(t.languageCode) === t.slug) {
                    // An unchanged slug is never renamed: that would change a live URL on an
                    // unrelated edit, e.g. when another channel's entity already shares it.
                    continue;
                }
                let suffix = 1;
                const alreadySuffixed = /-\d+$/;
                let holders: SlugHolder[];
                // Only the requested slug can be rejected, so that an error never names a slug
                // which the user did not type
                let isRequestedSlug = !options.generatedSlugs;
                do {
                    holders = await this.findSlugHolders(ctx, translationEntity, t, scope, input.id);
                    if (holders.length) {
                        if (isGlobalEntity && isRequestedSlug && holders.some(h => !isGlobalOwner(h))) {
                            await this.assertNotTakenInStore(ctx, translationEntity, t, scope, input.id);
                        }
                        suffix++;
                        if (alreadySuffixed.test(t.slug)) {
                            t.slug = t.slug.replace(alreadySuffixed, `-${suffix}`);
                        } else {
                            t.slug = `${t.slug}-${suffix}`;
                        }
                        isRequestedSlug = false;
                    }
                } while (holders.length);
            }
        }
        return input;
    }

    /**
     * @description
     * Throws if adding the given entities to the Store would leave two non-deleted entities
     * with the same slug and language in that Store. Called before the assignment is written.
     *
     * The slug lives on the translation row, which is shared by every Store the entity is in,
     * so the conflict cannot be resolved by renaming in the target Store only. Rejecting the
     * assignment is the only behaviour that cannot silently change a URL in another Store.
     *
     * @since 4.0.0
     */
    async assertNoConflictsInStore<E extends TranslationEntity>(
        ctx: RequestContext,
        translationEntity: Type<E>,
        entityIds: ID[],
        storeId: ID,
    ): Promise<void> {
        if (!entityIds.length) {
            return;
        }
        const repo = this.connection.getRepository(ctx, translationEntity);
        const baseType = this.getBaseType(translationEntity);
        // Entities already in the Store are not being added to it, so they cannot add a clash.
        const assignedQb = repo
            .createQueryBuilder('translation')
            .innerJoin('translation.base', 'base')
            .where('base.id IN (:...entityIds)', { entityIds })
            .select('base.id', 'id')
            .distinct(true);
        assignedQb.andWhere(
            this.channelAssignmentService.storeCatalogConditionOrThrow(
                assignedQb,
                baseType,
                'base',
                storeId,
                'member',
            ),
        );
        const alreadyAssigned: Array<{ id: ID }> = await assignedQb.getRawMany();
        // This runs for both uniqueness scopes: with 'global', existing data may still hold
        // per-Store duplicates written before the scope was switched.
        const baseIds = entityIds.filter(id => !alreadyAssigned.some(a => idsAreEqual(a.id, id)));
        if (!baseIds.length) {
            return;
        }
        const incoming = await repo
            .createQueryBuilder('translation')
            .innerJoinAndSelect('translation.base', 'base')
            .where('base.id IN (:...baseIds)', { baseIds })
            .andWhere(this.notDeleted(translationEntity))
            .getMany();
        if (!incoming.length) {
            return;
        }
        const conflicts: string[] = [];
        // Conflicts among the entities being assigned.
        const seen = new Map<string, ID>();
        for (const t of incoming) {
            const key = `${t.languageCode}:${t.slug}`;
            const other = seen.get(key);
            if (other != null && !idsAreEqual(other, t.base.id)) {
                conflicts.push(t.slug);
            }
            seen.set(key, t.base.id);
        }
        // Conflicts with entities already in the target Store.
        const existingQb = repo
            .createQueryBuilder('translation')
            .innerJoin('translation.base', 'base')
            .where(this.notDeleted(translationEntity))
            .andWhere('base.id NOT IN (:...baseIds)', { baseIds })
            .andWhere('translation.slug IN (:...slugs)', { slugs: unique(incoming.map(t => t.slug)) });
        existingQb.andWhere(
            this.channelAssignmentService.storeCatalogConditionOrThrow(
                existingQb,
                baseType,
                'base',
                storeId,
                'member',
            ),
        );
        const existing = await existingQb.getMany();
        for (const e of existing) {
            if (incoming.some(t => t.slug === e.slug && t.languageCode === e.languageCode)) {
                conflicts.push(e.slug);
            }
        }
        if (conflicts.length) {
            throw new UserInputError('error.slug-conflict-in-channel', {
                slugs: unique(conflicts).join(', '),
            });
        }
    }

    /**
     * @description
     * Like {@link SlugValidator.assertNoConflictsInStore}, for the Store of the Channel.
     *
     * @deprecated Use `assertNoConflictsInStore()`. Channel is being replaced by Store.
     */
    assertNoConflictsInChannel<E extends TranslationEntity>(
        ctx: RequestContext,
        translationEntity: Type<E>,
        entityIds: ID[],
        channelId: ID,
    ): Promise<void> {
        return this.assertNoConflictsInStore(ctx, translationEntity, entityIds, channelId);
    }

    /**
     * @description
     * Finds the id of the entity with this slug in the context's Store. In a global context without
     * a Store, every entity is searched. More than one entity can match: the slug may exist in
     * several languages, and a global context sees the entities of every Store. The order is: a
     * translation in the request language, then in the channel default language; then (in a global
     * context) a globally owned entity; then the oldest entity, then the lowest id.
     */
    async resolveSlug<E extends TranslationEntity>(
        ctx: RequestContext,
        translationEntity: Type<E>,
        slug: string,
    ): Promise<ID | undefined> {
        const repo = this.connection.getRepository(ctx, translationEntity);
        const qb = repo.createQueryBuilder('translation').innerJoin('translation.base', 'base');
        const baseType = this.getBaseType(translationEntity);
        // A global context need not have a Store, and `ctx.storeId` throws without one.
        const storeId = ctx.isGlobal || readsSellerRowsOnly(ctx) ? ctx.store?.id : ctx.storeId;
        if (readsSellerRowsOnly(ctx)) {
            // A Seller context finds only the Seller's entities, in whichever Store
            restrictToSellerRows(qb, ctx, 'base');
        } else if (storeId != null) {
            // In the Shop API, a Product or Collection which is off sale in the Store must not hide
            // one on sale with the same slug. A Product which only a Seller sells is on sale.
            const listed =
                ctx.apiType === 'shop'
                    ? this.channelAssignmentService.storeCatalogCondition(
                          qb,
                          baseType,
                          'base',
                          storeId,
                          'offered',
                          ctx,
                      )
                    : undefined;
            if (listed) {
                qb.andWhere(listed);
            } else {
                this.channelAssignmentService.restrictToChannel(qb, baseType, 'base', storeId);
            }
        }
        qb.select('base.id', 'id');
        const isOwned = !!this.getBaseMetadata(translationEntity)?.findColumnWithPropertyName('ownerStoreId');
        if (isOwned) {
            qb.addSelect('base.ownerStoreId', 'ownerStoreId').addSelect(
                'base.ownerSellerId',
                'ownerSellerId',
            );
        }
        const rows: Array<
            { id: ID; languageCode: LanguageCode; createdAt: Date | string } & Partial<OwnerColumnValues>
        > = await qb
            .andWhere('translation.slug = :slug', { slug })
            .andWhere(this.notDeleted(translationEntity))
            .addSelect('translation.languageCode', 'languageCode')
            .addSelect('base.createdAt', 'createdAt')
            .getRawMany();
        if (!rows.length) {
            return undefined;
        }
        const defaultLanguageCode = getContextDefaultLanguageCode(
            ctx,
            this.configService.defaultLanguageCode,
        );
        const languageRank = (code: LanguageCode) => {
            if (code === ctx.languageCode) {
                return 2;
            }
            return code === defaultLanguageCode ? 1 : 0;
        };
        const best = new Map<string, { id: ID; rank: number; createdAt: number; global: boolean }>();
        for (const row of rows) {
            const key = String(row.id);
            const rank = languageRank(row.languageCode);
            const existing = best.get(key);
            if (!existing || existing.rank < rank) {
                best.set(key, {
                    id: row.id,
                    rank,
                    createdAt: new Date(row.createdAt).getTime(),
                    global: row.ownerStoreId == null && row.ownerSellerId == null,
                });
            }
        }
        let candidates = [...best.values()];
        const topRank = Math.max(...candidates.map(c => c.rank));
        candidates = candidates.filter(c => c.rank === topRank);
        if (ctx.isGlobal && candidates.some(c => c.global)) {
            candidates = candidates.filter(c => c.global);
        }
        candidates.sort((a, b) => a.createdAt - b.createdAt || compareIds(a.id, b.id));
        return candidates[0].id;
    }

    /**
     * @description
     * Returns where the slug of this entity must be unique, see {@link SlugScope}. Also used by the
     * {@link EntitySlugService} so that `slugForEntity` suggestions agree with the validation. Pass
     * the `owner` of the entity if it is already known, or that of an entity which is being created.
     */
    async getScope(
        ctx: RequestContext,
        translationEntity: Type<any>,
        baseId?: ID,
        owner?: OwnerColumnValues,
    ): Promise<SlugScope> {
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        const entityOwner = owner ?? (await this.getOwner(ctx, translationEntity, baseId));
        const storeIds: ID[] = [];
        if (baseId != null) {
            const rows = await this.getAssignedStoreIds(ctx, translationEntity, [baseId]);
            storeIds.push(...rows.map(r => r.channelId));
        } else if (readsSellerRowsOnly(ctx)) {
            // A Seller context without a Store creates entities which are in no Store
            if (ctx.store) {
                storeIds.push(ctx.store.id);
            }
        } else if (!ctx.isGlobal) {
            storeIds.push(ctx.storeId);
        }
        if (entityOwner?.ownerStoreId != null) {
            storeIds.push(entityOwner.ownerStoreId);
        }
        const channelIds = storeIds.length ? uniqueIds(storeIds) : ctx.store ? [ctx.store.id] : [];
        const uniqueness = await this.getUniquenessScope(ctx, translationEntity, baseId, channelIds);
        if (uniqueness === 'global') {
            return 'global';
        }
        const nonDefault = channelIds.filter(id => !idsAreEqual(id, defaultChannel.id));
        const isGlobalEntity = entityOwner != null && isGlobalOwner(entityOwner);
        if (isGlobalEntity) {
            return { storeIds: nonDefault, isGlobalEntity };
        }
        // An entity that is only in the default channel is checked against every entity.
        return nonDefault.length ? { storeIds: nonDefault, isGlobalEntity } : 'global';
    }

    /**
     * Limits the query to the entities at the alias `base` which are in the scope: the global ones,
     * if the scope is that of a global entity, and those in one of its Stores. The condition is
     * all SQL, so no `ALL` Stores are listed.
     *
     * @internal
     */
    async restrictToScope(
        ctx: RequestContext,
        qb: SelectQueryBuilder<any>,
        translationEntity: Type<any>,
        scope: Exclude<SlugScope, 'global'>,
    ): Promise<void> {
        const conditions: string[] = [];
        if (
            scope.isGlobalEntity &&
            this.getBaseMetadata(translationEntity)?.findColumnWithPropertyName('ownerStoreId')
        ) {
            conditions.push('(base.ownerStoreId IS NULL AND base.ownerSellerId IS NULL)');
        }
        if (scope.storeIds.length || scope.isGlobalEntity) {
            const stores = qb.subQuery().select('1').from(Store, 'scopestore');
            await this.restrictToScopeStores(ctx, stores, scope);
            stores.andWhere(this.isInStore(qb, translationEntity, 'scopestore.id'));
            conditions.push(`EXISTS ${stores.getQuery()}`);
        }
        qb.andWhere(`(${conditions.join(' OR ')})`);
    }

    /**
     * Limits a query on Stores, at the alias `scopestore`, to the Stores of the scope.
     */
    private async restrictToScopeStores(
        ctx: RequestContext,
        qb: SelectQueryBuilder<any>,
        scope: Exclude<SlugScope, 'global'>,
    ) {
        const conditions: string[] = [];
        if (scope.storeIds.length) {
            conditions.push('scopestore.id IN (:...scopeStoreIds)');
            qb.setParameter('scopeStoreIds', scope.storeIds);
        }
        if (scope.isGlobalEntity) {
            const defaultChannel = await this.channelService.getDefaultChannel(ctx);
            conditions.push(
                '(scopestore.globalCatalog = :scopeAll AND scopestore.id != :scopeDefaultStoreId)',
            );
            qb.setParameter('scopeAll', StoreGlobalCatalog.ALL);
            qb.setParameter('scopeDefaultStoreId', defaultChannel.id);
        }
        qb.andWhere(`(${conditions.join(' OR ')})`);
    }

    /**
     * The condition that the entity at the alias `base` is in the Store given as an SQL expression.
     */
    private isInStore(qb: SelectQueryBuilder<any>, translationEntity: Type<any>, storeRef: string): string {
        const baseType = this.getBaseType(translationEntity);
        const member = storeCatalogMemberCondition(qb, baseType, 'base', storeRef);
        if (member) {
            return member;
        }
        const channels = qb
            .subQuery()
            .select('1')
            .from(baseType, 'assigned')
            .innerJoin('assigned.channels', 'channel')
            .where('assigned.id = base.id')
            .andWhere(`channel.id = ${storeRef}`);
        return `EXISTS ${channels.getQuery()}`;
    }

    /**
     * The Channels each of the entities is assigned to, with a row.
     */
    private getAssignedStoreIds(
        ctx: RequestContext,
        translationEntity: Type<any>,
        baseIds: ID[],
    ): Promise<Array<{ id: ID; channelId: ID }>> {
        return this.connection
            .getRepository(ctx, translationEntity)
            .createQueryBuilder('translation')
            .innerJoin('translation.base', 'base')
            .innerJoin('base.channels', 'channel')
            .where('base.id IN (:...baseIds)', { baseIds })
            .select('base.id', 'id')
            .addSelect('channel.id', 'channelId')
            .distinct(true)
            .getRawMany();
    }

    /**
     * A query for the non-deleted entities which use the slug, with the aliases `translation` and
     * `base`.
     */
    private querySlugUse(
        qb: SelectQueryBuilder<any>,
        translationEntity: Type<TranslationEntity>,
        translation: { slug?: string | null; languageCode: LanguageCode },
        excludeBaseId?: ID | null,
    ) {
        qb.andWhere('translation.slug = :slug', { slug: translation.slug })
            .andWhere('translation.languageCode = :languageCode', {
                languageCode: translation.languageCode,
            })
            .andWhere(this.notDeleted(translationEntity));
        if (excludeBaseId) {
            qb.andWhere('base.id != :id', { id: excludeBaseId });
        }
    }

    /**
     * The entities which use the slug in the scope.
     */
    private async findSlugHolders(
        ctx: RequestContext,
        translationEntity: Type<TranslationEntity>,
        translation: { slug?: string | null; languageCode: LanguageCode },
        scope: SlugScope,
        excludeBaseId?: ID | null,
    ): Promise<SlugHolder[]> {
        const qb = this.connection
            .getRepository(ctx, translationEntity)
            .createQueryBuilder('translation')
            .innerJoin('translation.base', 'base')
            .select('base.id', 'id');
        if (this.getBaseMetadata(translationEntity)?.findColumnWithPropertyName('ownerStoreId')) {
            qb.addSelect('base.ownerStoreId', 'ownerStoreId').addSelect(
                'base.ownerSellerId',
                'ownerSellerId',
            );
        }
        this.querySlugUse(qb, translationEntity, translation, excludeBaseId);
        if (scope !== 'global') {
            await this.restrictToScope(ctx, qb, translationEntity, scope);
        }
        return qb.getRawMany();
    }

    /**
     * A global entity must not take over a slug which a Store, or a Seller, uses for its own
     * entity in a Store which also lists the global one. Throws, naming those Stores, if the scope
     * has such a Store.
     */
    private async assertNotTakenInStore(
        ctx: RequestContext,
        translationEntity: Type<TranslationEntity>,
        translation: { slug?: string | null; languageCode: LanguageCode },
        scope: SlugScope,
        excludeBaseId?: ID | null,
    ) {
        if (scope === 'global') {
            return;
        }
        const qb = this.connection
            .getRepository(ctx, Store)
            .createQueryBuilder('scopestore')
            .select('scopestore.code', 'code')
            .distinct(true)
            .innerJoin(translationEntity, 'translation', '1 = 1')
            .innerJoin('translation.base', 'base')
            .where('(base.ownerStoreId IS NOT NULL OR base.ownerSellerId IS NOT NULL)');
        this.querySlugUse(qb, translationEntity, translation, excludeBaseId);
        await this.restrictToScopeStores(ctx, qb, scope);
        qb.andWhere(this.isInStore(qb, translationEntity, 'scopestore.id'));
        const stores: Array<{ code: string }> = await qb.orderBy('scopestore.code', 'ASC').getRawMany();
        if (stores.length) {
            throw new UserInputError('error.slug-taken-in-store', {
                slug: translation.slug as string,
                stores: stores.map(store => store.code).join(', '),
            });
        }
    }

    /**
     * The owner of the existing entity, or of the one being created. Undefined for an entity
     * without owner columns.
     */
    private async getOwner(
        ctx: RequestContext,
        translationEntity: Type<any>,
        baseId?: ID,
        newOwner?: OwnerColumnValues,
    ): Promise<OwnerColumnValues | undefined> {
        const baseMetadata = this.getBaseMetadata(translationEntity);
        if (!baseMetadata?.findColumnWithPropertyName('ownerStoreId')) {
            return;
        }
        if (baseId == null) {
            return newOwner ?? getDefaultCreateOwner(ctx);
        }
        const entity = await this.connection.getRepository(ctx, baseMetadata.target).findOne({
            where: { id: baseId },
            select: { id: true, ownerStoreId: true, ownerSellerId: true },
            loadEagerRelations: false,
        });
        return (entity as OwnerColumnValues | null) ?? undefined;
    }

    private getBaseMetadata(translationEntity: Type<any>): EntityMetadata | undefined {
        return this.connection.rawConnection
            .getMetadata(translationEntity)
            .findRelationWithPropertyPath('base')?.inverseEntityMetadata;
    }

    private getBaseType(translationEntity: Type<any>): Type<any> {
        return this.getBaseMetadata(translationEntity)?.target as Type<any>;
    }

    private async getStoredSlugs(
        ctx: RequestContext,
        translationEntity: Type<any>,
        baseId?: ID,
    ): Promise<Map<LanguageCode, string>> {
        if (baseId == null) {
            return new Map();
        }
        const rows: Array<{ languageCode: LanguageCode; slug: string }> = await this.connection
            .getRepository(ctx, translationEntity)
            .createQueryBuilder('translation')
            .innerJoin('translation.base', 'base')
            .where('base.id = :baseId', { baseId })
            .select('translation.languageCode', 'languageCode')
            .addSelect('translation.slug', 'slug')
            .getRawMany();
        return new Map(rows.map(r => [r.languageCode, r.slug]));
    }

    private async getUniquenessScope(
        ctx: RequestContext,
        translationEntity: Type<any>,
        entityId: ID | undefined,
        channelIds: ID[],
    ): Promise<SlugUniquenessScope> {
        const strategy = this.configService.entityOptions.slugStrategy;
        if (!strategy?.getUniquenessScope) {
            return 'channel';
        }
        const entityName = this.getBaseMetadata(translationEntity)?.name ?? translationEntity.name;
        return strategy.getUniquenessScope(ctx, { entityName, entityId, channelIds });
    }

    private notDeleted<E extends TranslationEntity>(translationEntity: Type<E>): string {
        const baseMetadata = this.getBaseMetadata(translationEntity);
        return baseMetadata?.findColumnWithPropertyName('deletedAt') ? 'base.deletedAt IS NULL' : '1 = 1';
    }
}

function isGlobalOwner(owner: Partial<OwnerColumnValues>): boolean {
    return owner.ownerStoreId == null && owner.ownerSellerId == null;
}

function uniqueIds(ids: ID[]): ID[] {
    return [...new Map(ids.map(id => [String(id), id])).values()];
}

/**
 * Orders numeric ids numerically and other ids (e.g. UUIDs) as strings.
 */
function compareIds(a: ID, b: ID): number {
    const na = Number(a);
    const nb = Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
        return na - nb;
    }
    return String(a).localeCompare(String(b));
}
