import { Injectable } from '@nestjs/common';
import {
    AssignFacetsToChannelInput,
    CreateFacetInput,
    DeletionResponse,
    DeletionResult,
    LanguageCode,
    Permission,
    RemoveFacetFromChannelResult,
    RemoveFacetsFromChannelInput,
    UpdateFacetInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { IsNull } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import {
    EntityNotFoundError,
    ErrorResultUnion,
    FacetInUseError,
    ForbiddenError,
    Instrument,
    UserInputError,
} from '../../common';
import { getFallbackLanguageCodes } from '../../common/language-fallback';
import { ListQueryOptions } from '../../common/types/common-types';
import { Translated } from '../../common/types/locale-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { EntityOwner, VendureFindOneOptions } from '../../connection/types';
import { FacetValue } from '../../entity/facet-value/facet-value.entity';
import { FacetTranslation } from '../../entity/facet/facet-translation.entity';
import { Facet } from '../../entity/facet/facet.entity';
import { EventBus } from '../../event-bus';
import { FacetEvent } from '../../event-bus/events/facet-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker } from '../helpers/owner-access-checker/owner-access-checker';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import {
    getReadableOwners,
    getStoreIdOfRead,
    isReadableOwned,
    isVisibleInStore,
} from '../helpers/utils/owner-scope';
import { translateDeep } from '../helpers/utils/translate-entity';

import { ChannelService } from './channel.service';
import { FacetValueService } from './facet-value.service';
import { RoleService } from './role.service';

/**
 * @description
 * Contains methods relating to {@link Facet} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class FacetService {
    constructor(
        private connection: TransactionalConnection,
        private facetValueService: FacetValueService,
        private translatableSaver: TranslatableSaver,
        private listQueryBuilder: ListQueryBuilder,
        private configService: ConfigService,
        private channelService: ChannelService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private translator: TranslatorService,
        private roleService: RoleService,
        private ownerAccessChecker: OwnerAccessChecker,
    ) {}

    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<Facet>,
        relations?: RelationPaths<Facet>,
    ): Promise<PaginatedList<Translated<Facet>>> {
        return this.listQueryBuilder
            .build(Facet, options, {
                relations: relations ?? ['values', 'values.facet', 'channels'],
                ctx,
                channelId: getStoreIdOfRead(ctx),
                owners: getReadableOwners(ctx),
            })
            .getManyAndCount()
            .then(([facets, totalItems]) => {
                const items = facets.map(facet => this.translateWithReadableValues(ctx, facet));
                return {
                    items,
                    totalItems,
                };
            });
    }

    findOne(
        ctx: RequestContext,
        facetId: ID,
        relations?: RelationPaths<Facet>,
    ): Promise<Translated<Facet> | undefined> {
        return this.findOneReadable(ctx, facetId, {
            relations: relations ?? ['values', 'values.facet', 'channels'],
        }).then(facet => (facet && this.translateWithReadableValues(ctx, facet)) ?? undefined);
    }

    /**
     * A Facet of the active Channel which the context may read: a global one, or one of the
     * Store of the context. A global context reads every owner.
     */
    private async findOneReadable(
        ctx: RequestContext,
        facetId: ID,
        options: VendureFindOneOptions<Facet> = {},
    ): Promise<Facet | undefined> {
        const facet = await this.connection.findOneInChannel(
            ctx,
            Facet,
            facetId,
            getStoreIdOfRead(ctx),
            options,
        );
        return facet && isReadableOwned(ctx, facet) ? facet : undefined;
    }

    private async getReadableOrThrow(
        ctx: RequestContext,
        facetId: ID,
        options: VendureFindOneOptions<Facet> = {},
    ): Promise<Facet> {
        const facet = await this.findOneReadable(ctx, facetId, options);
        if (!facet) {
            throw new EntityNotFoundError('Facet', facetId);
        }
        return facet;
    }

    /**
     * A global Facet can hold FacetValues of several Stores. A Store sees only the global ones and
     * its own.
     */
    private translateWithReadableValues(ctx: RequestContext, facet: Facet): Translated<Facet> {
        if (facet.values) {
            facet.values = facet.values.filter(value => isReadableOwned(ctx, value));
        }
        return this.translator.translate(facet, ctx, ['values', ['values', 'facet']]);
    }

    async findByCode(
        ctx: RequestContext,
        facetCode: string,
        lang: LanguageCode,
    ): Promise<Translated<Facet> | undefined> {
        const relations = { values: { facet: true } };
        const repository = this.connection.getRepository(ctx, Facet);
        const languageCodes = getFallbackLanguageCodes(ctx, this.configService.defaultLanguageCode, lang);

        // A code is unique per owner. A Store finds its own Facet first, then the global one. A
        // global context and a Seller context, which owns no Facets, find the global one.
        const owners: EntityOwner[] =
            ctx.isGlobal || ctx.isSellerContext
                ? [{ kind: 'global' }]
                : [{ kind: 'store', storeId: ctx.storeId }, { kind: 'global' }];
        const candidates = await repository.find({
            where: owners.map(owner =>
                owner.kind === 'store'
                    ? { code: facetCode, ownerStoreId: owner.storeId, ownerSellerId: IsNull() }
                    : { code: facetCode, ownerStoreId: IsNull(), ownerSellerId: IsNull() },
            ),
            relations,
        });
        const facet =
            candidates.find(c => c.ownerStoreId != null) ?? candidates.find(c => c.ownerStoreId == null);
        if (!facet) {
            return undefined;
        }
        facet.values = facet.values.filter(value => isReadableOwned(ctx, value));
        return translateDeep(facet, languageCodes, ['values', ['values', 'facet']]);
    }

    /**
     * @description
     * Returns the Facet which contains the given FacetValue id.
     */
    async findByFacetValueId(ctx: RequestContext, id: ID): Promise<Translated<Facet> | undefined> {
        const facet = await this.connection
            .getRepository(ctx, Facet)
            .createQueryBuilder('facet')
            .leftJoinAndSelect('facet.translations', 'translations')
            .leftJoin('facet.values', 'facetValue')
            .where('facetValue.id = :id', { id })
            .getOne();
        if (facet) {
            return this.translator.translate(facet, ctx);
        }
    }

    async create(ctx: RequestContext, input: CreateFacetInput): Promise<Translated<Facet>> {
        const owner = await this.ownerAccessChecker.resolveCreateOwner(ctx, undefined, [
            Permission.CreateCatalog,
            Permission.CreateFacet,
        ]);
        const facet = await this.translatableSaver.create({
            ctx,
            input,
            entityType: Facet,
            translationType: FacetTranslation,
            beforeSave: async f => {
                Object.assign(f, owner);
                f.code = await this.ensureUniqueCode(ctx, f.code, f);
                await this.channelService.assignToCurrentChannel(f, ctx);
            },
        });
        const facetWithRelations = await this.customFieldRelationService.updateRelations(
            ctx,
            Facet,
            input,
            facet,
        );
        await this.eventBus.publish(new FacetEvent(ctx, facetWithRelations, 'created', input));
        return assertFound(this.findOne(ctx, facet.id));
    }

    async update(ctx: RequestContext, input: UpdateFacetInput): Promise<Translated<Facet>> {
        // Ensure the entity belongs to the active channel, and that the context may edit it.
        const existing = await this.getReadableOrThrow(ctx, input.id);
        await this.ownerAccessChecker.assertCanEdit(ctx, existing, [
            Permission.UpdateCatalog,
            Permission.UpdateFacet,
        ]);
        const facet = await this.translatableSaver.update({
            ctx,
            input,
            entityType: Facet,
            translationType: FacetTranslation,
            beforeSave: async f => {
                if (f.code) {
                    f.code = await this.ensureUniqueCode(ctx, f.code, existing);
                }
            },
        });
        await this.customFieldRelationService.updateRelations(ctx, Facet, input, facet);
        await this.eventBus.publish(new FacetEvent(ctx, facet, 'updated', input));
        return assertFound(this.findOne(ctx, facet.id));
    }

    async delete(ctx: RequestContext, id: ID, force: boolean = false): Promise<DeletionResponse> {
        const facet = await this.getReadableOrThrow(ctx, id, { relations: ['values'] });
        await this.ownerAccessChecker.assertCanEdit(ctx, facet, [
            Permission.DeleteCatalog,
            Permission.DeleteFacet,
        ]);
        let productCount = 0;
        let variantCount = 0;
        if (facet.values.length) {
            const counts = await this.facetValueService.checkFacetValueUsage(
                ctx,
                facet.values.map(fv => fv.id),
            );
            productCount = counts.productCount;
            variantCount = counts.variantCount;
        }

        const isInUse = !!(productCount || variantCount);
        const both = !!(productCount && variantCount) ? 'both' : 'single';
        const i18nVars = { products: productCount, variants: variantCount, both, facetCode: facet.code };
        let message = '';
        let result: DeletionResult;
        const deletedFacet = new Facet(facet);

        if (!isInUse) {
            await this.connection.getRepository(ctx, Facet).remove(facet);
            await this.eventBus.publish(new FacetEvent(ctx, deletedFacet, 'deleted', id));
            result = DeletionResult.DELETED;
        } else if (force) {
            await this.connection.getRepository(ctx, Facet).remove(facet);
            await this.eventBus.publish(new FacetEvent(ctx, deletedFacet, 'deleted', id));
            message = ctx.translate('message.facet-force-deleted', i18nVars);
            result = DeletionResult.DELETED;
        } else {
            message = ctx.translate('message.facet-used', i18nVars);
            result = DeletionResult.NOT_DELETED;
        }

        return {
            result,
            message,
        };
    }

    /**
     * Checks to ensure the Facet code is unique for the owner of the Facet: globally, or within its
     * Store. If there is a conflict, then the code is suffixed with an incrementing integer.
     */
    private async ensureUniqueCode(ctx: RequestContext, code: string, facet: Facet) {
        const id = facet.id as ID | undefined;
        let candidate = code;
        let suffix = 1;
        let conflict = false;
        const alreadySuffixed = /-\d+$/;
        do {
            const match = await this.connection.getRepository(ctx, Facet).findOne({
                where: {
                    code: candidate,
                    ownerStoreId: facet.ownerStoreId ?? IsNull(),
                    ownerSellerId: facet.ownerSellerId ?? IsNull(),
                },
            });

            conflict = !!match && ((id != null && !idsAreEqual(match.id, id)) || id == null);
            if (conflict) {
                suffix++;
                if (alreadySuffixed.test(candidate)) {
                    candidate = candidate.replace(alreadySuffixed, `-${suffix}`);
                } else {
                    candidate = `${candidate}-${suffix}`;
                }
            }
        } while (conflict);

        return candidate;
    }

    /**
     * @description
     * Assigns Facets to the specified Channel
     */
    async assignFacetsToChannel(
        ctx: RequestContext,
        input: AssignFacetsToChannelInput,
    ): Promise<Array<Translated<Facet>>> {
        const hasPermission = await this.roleService.userHasAnyPermissionsOn(
            ctx,
            { storeId: input.channelId },
            [Permission.UpdateFacet, Permission.UpdateCatalog],
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        // Source entities must be visible in the active Channel (GHSA-422x-jq57-j238).
        const facetsToAssign = await this.connection
            .findByIdsInChannel(ctx, Facet, input.facetIds, getStoreIdOfRead(ctx), {
                relations: { values: true },
            })
            .then(facets => facets.filter(facet => isReadableOwned(ctx, facet)));
        // Only the values which the target Channel's Store can see: the global ones and its own. A
        // value of another Store would be hidden there anyway.
        // TODO(v4-channels P11-2): the target Channel's Store has the Channel's id while Channel exists.
        const valuesToAssign = facetsToAssign.flatMap(facet =>
            facet.values.filter(value => isVisibleInStore(value, input.channelId)),
        );

        await Promise.all<any>([
            ...facetsToAssign.map(async facet => {
                return this.channelService.assignToChannels(ctx, Facet, facet.id, [input.channelId]);
            }),
            ...valuesToAssign.map(async value =>
                this.channelService.assignToChannels(ctx, FacetValue, value.id, [input.channelId]),
            ),
        ]);
        return this.connection
            .findByIdsInChannel(
                ctx,
                Facet,
                facetsToAssign.map(f => f.id),
                getStoreIdOfRead(ctx),
                {},
            )
            .then(facets => facets.map(facet => translateDeep(facet, ctx.languageCode)));
    }

    /**
     * @description
     * Remove Facets from the specified Channel
     */
    async removeFacetsFromChannel(
        ctx: RequestContext,
        input: RemoveFacetsFromChannelInput,
    ): Promise<Array<ErrorResultUnion<RemoveFacetFromChannelResult, Facet>>> {
        const hasPermission = await this.roleService.userHasAnyPermissionsOn(
            ctx,
            { storeId: input.channelId },
            [Permission.DeleteFacet, Permission.DeleteCatalog],
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        if (idsAreEqual(input.channelId, defaultChannel.id)) {
            throw new UserInputError('error.items-cannot-be-removed-from-default-channel');
        }
        // Source entities must be visible in the active Channel (GHSA-422x-jq57-j238).
        const facetsToRemove = await this.connection
            .findByIdsInChannel(ctx, Facet, input.facetIds, getStoreIdOfRead(ctx), {
                relations: { values: true },
            })
            .then(facets => facets.filter(facet => isReadableOwned(ctx, facet)));

        // Every value of a removed Facet leaves the Channel, whoever owns it: a value whose Facet is
        // not in the Channel would be an orphan there. The in-use check counts them all.
        const results: Array<ErrorResultUnion<RemoveFacetFromChannelResult, Facet>> = [];

        for (const facet of facetsToRemove) {
            let productCount = 0;
            let variantCount = 0;
            if (facet.values.length) {
                const counts = await this.facetValueService.checkFacetValueUsage(
                    ctx,
                    facet.values.map(fv => fv.id),
                    input.channelId,
                );
                productCount = counts.productCount;
                variantCount = counts.variantCount;

                const isInUse = !!(productCount || variantCount);
                const both = !!(productCount && variantCount) ? 'both' : 'single';
                const i18nVars = { products: productCount, variants: variantCount, both };
                let result: Translated<Facet> | undefined;

                if (!isInUse || input.force) {
                    await this.channelService.removeFromChannels(ctx, Facet, facet.id, [input.channelId]);
                    await Promise.all(
                        facet.values.map(fv =>
                            this.channelService.removeFromChannels(ctx, FacetValue, fv.id, [input.channelId]),
                        ),
                    );
                    result = await this.findOne(ctx, facet.id);
                    if (result) {
                        results.push(result);
                    }
                } else {
                    results.push(new FacetInUseError({ facetCode: facet.code, productCount, variantCount }));
                }
            }
        }

        return results;
    }
}
