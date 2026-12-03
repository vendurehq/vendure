import { Injectable } from '@nestjs/common';
import { LanguageCode } from '@vendure/common/lib/generated-types';
import { normalizeString } from '@vendure/common/lib/normalize-string';
import { ID, Type } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { In, Not } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { UserInputError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { SlugUniquenessScope } from '../../../config/entity/slug-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import { Store, StoreGlobalCatalog } from '../../../entity/store/store.entity';
import { ChannelService } from '../../services/channel.service';
import { ChannelAssignmentService } from '../channel-assignment/channel-assignment.service';
import { getStoreCatalogAssignment } from '../channel-assignment/store-catalog-membership';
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
 * The Stores (which have the ids of their Channels) within which a slug must be unique: those in
 * `storeIds` and, if `allStores` is true, every Store whose `globalCatalog` is `ALL`. The latter
 * are not listed one by one, as there may be very many of them. `'global'` means every Store.
 */
export type SlugScope = { storeIds: ID[]; allStores: boolean } | 'global';

interface SlugHolder {
    base: any;
    storeIds: ID[];
}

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
 * While Channel exists, the default Channel is a special case: every entity is assigned to it, so
 * it is only taken into account for entities that are in no other Store. Such entities are checked
 * against every entity, which keeps a single-channel shop behaving exactly as before.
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
     */
    async validateSlugs<T extends InputWithSlug, E extends TranslationEntity>(
        ctx: RequestContext,
        input: T,
        translationEntity: Type<E>,
        owner?: OwnerColumnValues,
    ): Promise<T> {
        if (!input.translations?.some(t => !!t.slug)) {
            return input;
        }
        const entityOwner = await this.getOwner(ctx, translationEntity, input.id ?? undefined, owner);
        const isGlobalEntity =
            entityOwner != null && entityOwner.ownerStoreId == null && entityOwner.ownerSellerId == null;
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
                let isRequestedSlug = true;
                do {
                    holders = await this.findSlugHolders(ctx, translationEntity, t, scope, input.id);
                    if (holders.length) {
                        if (isGlobalEntity && isRequestedSlug) {
                            await this.assertNotTakenInStore(ctx, t.slug, holders);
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
     * Throws if assigning the given entities to the channel would leave two non-deleted entities
     * with the same slug and language in that channel. Called before the assignment is written.
     *
     * The slug lives on the translation row, which is shared by every channel the entity is in,
     * so the conflict cannot be resolved by renaming in the target channel only. Rejecting the
     * assignment is the only behaviour that cannot silently change a URL in another channel.
     */
    async assertNoConflictsInChannel<E extends TranslationEntity>(
        ctx: RequestContext,
        translationEntity: Type<E>,
        entityIds: ID[],
        channelId: ID,
    ): Promise<void> {
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        if (!entityIds.length || idsAreEqual(defaultChannel.id, channelId)) {
            // Every entity is already in the default channel.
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
        this.channelAssignmentService.restrictToChannel(assignedQb, baseType, 'base', channelId);
        const alreadyAssigned: Array<{ id: ID }> = await assignedQb.getRawMany();
        // This runs for both uniqueness scopes: with 'global', existing data may still hold
        // per-channel duplicates written before the scope was switched.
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
        // Conflicts with entities already in the target channel.
        const existingQb = repo
            .createQueryBuilder('translation')
            .innerJoin('translation.base', 'base')
            .where(this.notDeleted(translationEntity))
            .andWhere('base.id NOT IN (:...baseIds)', { baseIds })
            .andWhere('translation.slug IN (:...slugs)', { slugs: unique(incoming.map(t => t.slug)) });
        this.channelAssignmentService.restrictToChannel(existingQb, baseType, 'base', channelId);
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
        // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
        const storeId = ctx.isGlobal ? ctx.store?.id : ctx.storeId;
        if (storeId != null) {
            // In the Shop API, a Product or Collection which is off sale in the Store must not hide
            // a listed one with the same slug.
            const listed =
                ctx.apiType === 'shop'
                    ? this.channelAssignmentService.storeCatalogCondition(
                          qb,
                          baseType,
                          'base',
                          storeId,
                          'listed',
                      )
                    : undefined;
            if (listed) {
                qb.andWhere(listed);
            } else {
                this.channelAssignmentService.restrictToChannel(qb, baseType, 'base', storeId);
            }
        }
        qb.select('base.id', 'id');
        const isOwned = !!repo.metadata
            .findRelationWithPropertyPath('base')
            ?.inverseEntityMetadata.findColumnWithPropertyName('ownerStoreId');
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
        const languageRank = (code: LanguageCode) => {
            if (code === ctx.languageCode) {
                return 2;
            }
            // TODO(v4-channels P5-6): slug lookups also run in a global context (no Store); global: config default, else ctx.store.defaultLanguageCode.
            return code === ctx.channel.defaultLanguageCode ? 1 : 0;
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
     * Returns the Stores within which the slug must be unique for this entity, or `'global'`.
     * Also used by the {@link EntitySlugService} so that `slugForEntity` suggestions agree with
     * the validation. The `owner` is that of an entity which is being created.
     */
    async getScope(
        ctx: RequestContext,
        translationEntity: Type<any>,
        baseId?: ID,
        owner?: OwnerColumnValues,
    ): Promise<SlugScope> {
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        const isCatalogEntity = !!getStoreCatalogAssignment(this.getBaseType(translationEntity));
        const entityOwner =
            baseId != null
                ? await this.getOwner(ctx, translationEntity, baseId)
                : (owner ?? (await this.getOwner(ctx, translationEntity)));
        const storeIds: ID[] = [];
        if (baseId != null) {
            const rows = await this.getAssignedStoreIds(ctx, translationEntity, [baseId]);
            storeIds.push(...rows.map(r => r.channelId));
        } else if (!ctx.isGlobal) {
            storeIds.push(ctx.storeId);
        }
        if (entityOwner?.ownerStoreId != null) {
            storeIds.push(entityOwner.ownerStoreId);
        }
        // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
        const channelIds = storeIds.length ? uniqueIds(storeIds) : [ctx.channelId];
        const uniqueness = await this.getUniquenessScope(ctx, translationEntity, baseId, channelIds);
        if (uniqueness === 'global') {
            return 'global';
        }
        const nonDefault = channelIds.filter(id => !idsAreEqual(id, defaultChannel.id));
        // A global entity is also listed in every Store with `globalCatalog: ALL`
        const allStores =
            isCatalogEntity &&
            entityOwner != null &&
            entityOwner.ownerStoreId == null &&
            entityOwner.ownerSellerId == null &&
            (await this.connection.getRepository(ctx, Store).exists({
                where: { globalCatalog: StoreGlobalCatalog.ALL, id: Not(defaultChannel.id) },
            }));
        // An entity that is only in the default channel is checked against every entity.
        return nonDefault.length || allStores ? { storeIds: nonDefault, allStores } : 'global';
    }

    /**
     * Returns the ids of the Stores of the scope which each of the entities is in, keyed by entity
     * id. For a Product or Collection this includes the Stores which list it without a row.
     *
     * @internal
     */
    async getStoreIdsInScope(
        ctx: RequestContext,
        translationEntity: Type<any>,
        baseIds: ID[],
        scope: Exclude<SlugScope, 'global'>,
    ): Promise<Map<string, ID[]>> {
        const baseType = this.getBaseType(translationEntity);
        const result = new Map<string, ID[]>();
        if (getStoreCatalogAssignment(baseType)) {
            const members = await this.channelAssignmentService.getStoreIdsOfMembers(ctx, baseType, baseIds);
            members.forEach((storeIds, baseId) => result.set(baseId, storeIds));
        } else {
            for (const row of await this.getAssignedStoreIds(ctx, translationEntity, baseIds)) {
                result.set(String(row.id), [...(result.get(String(row.id)) ?? []), row.channelId]);
            }
        }
        const inScope = new Set(scope.storeIds.map(String));
        if (scope.allStores) {
            const defaultChannel = await this.channelService.getDefaultChannel(ctx);
            const allStores = await this.connection.getRepository(ctx, Store).find({
                where: { globalCatalog: StoreGlobalCatalog.ALL, id: Not(defaultChannel.id) },
                select: { id: true },
            });
            allStores.forEach(store => inScope.add(String(store.id)));
        }
        for (const [baseId, storeIds] of result) {
            result.set(
                baseId,
                storeIds.filter(id => inScope.has(String(id))),
            );
        }
        return result;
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
     * The non-deleted entities which use the slug in the scope, with the Stores of the scope each
     * of them is in. The query does not list the Stores of the scope: it finds the entities with
     * the slug, and their Stores are then compared with the scope.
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
            .innerJoinAndSelect('translation.base', 'base')
            .where('translation.slug = :slug', { slug: translation.slug })
            .andWhere('translation.languageCode = :languageCode', {
                languageCode: translation.languageCode,
            })
            .andWhere(this.notDeleted(translationEntity));
        if (excludeBaseId) {
            qb.andWhere('translation.base != :id', { id: excludeBaseId });
        }
        const matches = await qb.getMany();
        if (scope === 'global' || !matches.length) {
            return matches.map(m => ({ base: m.base, storeIds: [] }));
        }
        const storeIds = await this.getStoreIdsInScope(
            ctx,
            translationEntity,
            matches.map(m => m.base.id),
            scope,
        );
        return matches
            .map(m => ({ base: m.base, storeIds: storeIds.get(String(m.base.id)) ?? [] }))
            .filter(holder => holder.storeIds.length);
    }

    /**
     * A global entity must not take over a slug which a Store, or a Seller, uses for its own
     * entity in a Store which also lists the global one.
     */
    private async assertNotTakenInStore(ctx: RequestContext, slug: string, holders: SlugHolder[]) {
        const storeIds = uniqueIds(
            holders
                .filter(h => h.base.ownerStoreId != null || h.base.ownerSellerId != null)
                .flatMap(h => h.storeIds),
        );
        if (!storeIds.length) {
            return;
        }
        const stores = await this.connection.getRepository(ctx, Store).find({
            where: { id: In(storeIds) },
            order: { code: 'ASC' },
        });
        throw new UserInputError('error.slug-taken-in-store', {
            slug,
            store: stores.map(store => store.code).join(', '),
        });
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
        const baseMetadata = this.connection.rawConnection
            .getMetadata(translationEntity)
            .findRelationWithPropertyPath('base')?.inverseEntityMetadata;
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

    private getBaseType(translationEntity: Type<any>): Type<any> {
        return this.connection.rawConnection
            .getMetadata(translationEntity)
            .findRelationWithPropertyPath('base')?.inverseEntityMetadata.target as Type<any>;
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
        const entityName =
            this.connection.rawConnection.getMetadata(translationEntity).findRelationWithPropertyPath('base')
                ?.inverseEntityMetadata.name ?? translationEntity.name;
        return strategy.getUniquenessScope(ctx, { entityName, entityId, channelIds });
    }

    private notDeleted<E extends TranslationEntity>(translationEntity: Type<E>): string {
        const baseMetadata = this.connection.rawConnection
            .getMetadata(translationEntity)
            .findRelationWithPropertyPath('base')?.inverseEntityMetadata;
        return baseMetadata?.findColumnWithPropertyName('deletedAt') ? 'base.deletedAt IS NULL' : '1 = 1';
    }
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
