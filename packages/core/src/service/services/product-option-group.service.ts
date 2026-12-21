import { Injectable } from '@nestjs/common';
import {
    CreateProductOptionGroupInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    UpdateProductOptionGroupInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { In, IsNull } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { EntityNotFoundError, ErrorResultUnion, ForbiddenError } from '../../common';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { Translated } from '../../common/types/locale-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { readsSellerRowsOnly, restrictToSellerRows } from '../../connection/seller-read-scope';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { VendureFindOneOptions } from '../../connection/types';
import { ProductOptionGroupTranslation } from '../../entity/product-option-group/product-option-group-translation.entity';
import { ProductOptionGroup } from '../../entity/product-option-group/product-option-group.entity';
import { ProductOption } from '../../entity/product-option/product-option.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Product } from '../../entity/product/product.entity';
import { EventBus } from '../../event-bus';
import { ProductOptionGroupEvent } from '../../event-bus/events/product-option-group-event';
import { ChannelEnabledChecker } from '../helpers/channel-enabled-checker/channel-enabled-checker';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker, SELLER_OWNABLE } from '../helpers/owner-access-checker/owner-access-checker';
import { StoreAssignmentService } from '../helpers/store-assignment/store-assignment.service';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import {
    applyReadableOptionGroupFilter,
    isOptionGroupReadable,
} from '../helpers/utils/option-group-readability';
import { getReadScope } from '../helpers/utils/owner-scope';

import { BuyerVisibilityService } from './buyer-visibility.service';
import { ProductOptionService } from './product-option.service';
import { RoleService } from './role.service';

/**
 * @description
 * Contains methods relating to {@link ProductOptionGroup} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class ProductOptionGroupService {
    constructor(
        private connection: TransactionalConnection,
        private translatableSaver: TranslatableSaver,
        private customFieldRelationService: CustomFieldRelationService,
        private productOptionService: ProductOptionService,
        private eventBus: EventBus,
        private translator: TranslatorService,
        private listQueryBuilder: ListQueryBuilder,
        private roleService: RoleService,
        private ownerAccessChecker: OwnerAccessChecker,
        private storeAssignmentService: StoreAssignmentService,
        private channelEnabledChecker: ChannelEnabledChecker,
        private buyerVisibilityService: BuyerVisibilityService,
    ) {}

    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<ProductOptionGroup>,
        relations?: RelationPaths<ProductOptionGroup>,
    ): Promise<PaginatedList<Translated<ProductOptionGroup>>> {
        const qb = this.listQueryBuilder.build(ProductOptionGroup, options, {
            relations: relations ?? ['options'],
            ctx,
            // applyReadableOptionGroupFilter() limits the owners, and also reads the groups of the
            // Products in the Store
            owners: null,
            where: {
                deletedAt: IsNull(),
            },
        });
        return applyReadableOptionGroupFilter(ctx, qb, qb.alias)
            .getManyAndCount()
            .then(([groups, totalItems]) => ({
                items: groups.map(group => this.translator.translate(group, ctx, ['options'])),
                totalItems,
            }));
    }

    findOne(
        ctx: RequestContext,
        id: ID,
        relations?: RelationPaths<ProductOptionGroup>,
        findOneOptions?: { includeSoftDeleted: boolean },
    ): Promise<Translated<ProductOptionGroup> | undefined> {
        return this.connection
            .getRepository(ctx, ProductOptionGroup)
            .findOne({
                where: { id },
                relations: findOptionsArrayToObject<ProductOptionGroup>(relations ?? ['options']),
            })
            .then(async group => {
                const includeSoftDeleted = findOneOptions?.includeSoftDeleted ?? false;
                if (
                    !group ||
                    !(await isOptionGroupReadable(ctx, this.connection, group, {
                        includeSoftDeletedProducts: includeSoftDeleted,
                    }))
                ) {
                    return undefined;
                }
                if (group.deletedAt && !includeSoftDeleted) {
                    return undefined;
                }
                return this.translator.translate(group, ctx, ['options']);
            });
    }

    /**
     * @description
     * The group of a ProductOption which was already read in the context, even if the group is
     * soft-deleted. An option is readable only where its group is, so the group is not checked
     * again: it may be readable only through a Product which has since been deleted, as for the
     * variants of old order lines.
     *
     * @since 4.0.0
     */
    async findGroupOfReadableOption(
        ctx: RequestContext,
        groupId: ID,
    ): Promise<Translated<ProductOptionGroup> | undefined> {
        const group = await this.connection.getRepository(ctx, ProductOptionGroup).findOne({
            where: { id: groupId },
            relations: { options: true },
        });
        return group ? this.translator.translate(group, ctx, ['options']) : undefined;
    }

    async getOptionGroupsByProductId(
        ctx: RequestContext,
        id: ID,
    ): Promise<Array<Translated<ProductOptionGroup>>> {
        let groups = await this.connection
            .getRepository(ctx, ProductOptionGroup)
            .createQueryBuilder('optionGroup')
            .leftJoinAndSelect('optionGroup.translations', 'translations')
            .leftJoinAndSelect('optionGroup.options', 'options')
            .leftJoinAndSelect('options.translations', 'optionTranslations')
            .innerJoin('optionGroup.products', 'product', 'product.id = :productId', { productId: id })
            .where('optionGroup.deletedAt IS NULL')
            .orderBy('optionGroup.id', 'ASC')
            .getMany();
        if (ctx.apiType === 'shop') {
            groups = await this.withOptionsOfShownVariants(ctx, id, groups);
        }
        return groups.map(group => this.translator.translate(group, ctx, ['options']));
    }

    /**
     * In the Shop API, only the options of the Product's variants which the Shop API shows and the
     * active buyer may see, as `Product.variants` returns them. A group which then has no options
     * is left out.
     */
    private async withOptionsOfShownVariants(
        ctx: RequestContext,
        productId: ID,
        groups: ProductOptionGroup[],
    ): Promise<ProductOptionGroup[]> {
        if (!groups.some(group => group.options?.length)) {
            return groups;
        }
        const qb = this.connection
            .getRepository(ctx, ProductVariant)
            .createQueryBuilder('variant')
            .select('option.id', 'id')
            .distinct(true)
            .innerJoin('variant.options', 'option')
            .where('variant.productId = :productId', { productId })
            .andWhere('variant.deletedAt IS NULL');
        await this.channelEnabledChecker.applyToQuery(ctx, qb, ProductVariant, 'variant');
        await this.buyerVisibilityService.applyActiveBuyerVariantCondition(ctx, qb, 'variant');
        const rows = await qb.getRawMany<{ id: ID }>();
        const shownOptionIds = new Set(rows.map(row => String(row.id)));
        return groups
            .map(group => {
                if (!group.options?.length) {
                    return group;
                }
                const options = group.options.filter(option => shownOptionIds.has(String(option.id)));
                return options.length ? Object.assign(group, { options }) : undefined;
            })
            .filter((group): group is ProductOptionGroup => group != null);
    }

    /**
     * @description
     * Returns the number of non-deleted Products in the current store
     * that use the given ProductOptionGroup.
     */
    getProductCount(ctx: RequestContext, optionGroupId: ID): Promise<number> {
        const qb = this.connection
            .getRepository(ctx, Product)
            .createQueryBuilder('product')
            .innerJoin('product.optionGroups', 'optionGroup', 'optionGroup.id = :optionGroupId', {
                optionGroupId,
            })
            .where('product.deletedAt IS NULL');
        if (readsSellerRowsOnly(ctx)) {
            return restrictToSellerRows(qb, ctx) ? qb.getCount() : Promise.resolve(0);
        }
        // A global context without a Store counts the Products of every Store
        const storeId = getReadScope(ctx).catalogStoreId;
        if (storeId == null) {
            return qb.getCount();
        }
        return qb
            .andWhere(
                this.storeAssignmentService.storeCatalogConditionOrThrow(
                    qb,
                    Product,
                    'product',
                    storeId,
                    'member',
                    ctx,
                ),
            )
            .getCount();
    }

    async create(
        ctx: RequestContext,
        input: Omit<CreateProductOptionGroupInput, 'options'>,
    ): Promise<Translated<ProductOptionGroup>> {
        const { owner: ownerInput, ...groupInput } = input;
        const owner = await this.ownerAccessChecker.resolveCreateOwner(
            ctx,
            ownerInput,
            [Permission.CreateCatalog, Permission.CreateProduct],
            SELLER_OWNABLE,
        );
        const group = await this.translatableSaver.create({
            ctx,
            input: groupInput,
            entityType: ProductOptionGroup,
            translationType: ProductOptionGroupTranslation,
            beforeSave: g => {
                Object.assign(g, owner);
            },
        });
        const groupWithRelations = await this.customFieldRelationService.updateRelations(
            ctx,
            ProductOptionGroup,
            input,
            group,
        );
        await this.eventBus.publish(new ProductOptionGroupEvent(ctx, groupWithRelations, 'created', input));
        return assertFound(this.findOne(ctx, group.id));
    }

    async update(
        ctx: RequestContext,
        input: UpdateProductOptionGroupInput,
    ): Promise<Translated<ProductOptionGroup>> {
        // Only the owner, or a global admin, may edit the group's base data. Any Store which reads
        // the group may set its Store-scoped custom fields.
        const existing = await this.getReadableGroupOrThrow(ctx, input.id, { relations: ['translations'] });
        await this.ownerAccessChecker.assertCanUpdate(ctx, {
            owner: existing,
            entityType: ProductOptionGroup,
            entity: existing,
            input,
            storeFields: [],
            permissions: [Permission.UpdateCatalog, Permission.UpdateProduct],
        });
        const group = await this.translatableSaver.update({
            ctx,
            input,
            entityType: ProductOptionGroup,
            translationType: ProductOptionGroupTranslation,
        });
        await this.customFieldRelationService.updateRelations(ctx, ProductOptionGroup, input, group);
        await this.eventBus.publish(new ProductOptionGroupEvent(ctx, group, 'updated', input));
        return assertFound(this.findOne(ctx, group.id));
    }

    /**
     * @description
     * Deletes a ProductOptionGroup. If the group is in use by any Products, the deletion
     * will fail unless `force` is set to `true`.
     */
    async delete(ctx: RequestContext, id: ID, force: boolean = false): Promise<DeletionResponse> {
        const optionGroup = await this.getReadableGroupOrThrow(ctx, id, {
            relationLoadStrategy: 'query',
            loadEagerRelations: false,
            relations: ['options', 'products'],
        });
        await this.ownerAccessChecker.assertCanEdit(ctx, optionGroup, [
            Permission.DeleteCatalog,
            Permission.DeleteProduct,
        ]);
        const productCount = optionGroup.products?.filter(p => p.deletedAt == null).length ?? 0;
        if (productCount > 0 && !force) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.product-option-group-used', {
                    code: optionGroup.code,
                    count: productCount,
                }),
            };
        }
        if (productCount > 0 && force) {
            // Detach from all products
            for (const product of optionGroup.products) {
                await this.connection
                    .getRepository(ctx, Product)
                    .createQueryBuilder()
                    .relation('optionGroups')
                    .of(product.id)
                    .remove(id);
            }
        }

        const deletedOptionGroup = new ProductOptionGroup(optionGroup);

        // Delete child options first
        const optionsToDelete = optionGroup.options?.filter(o => !o.deletedAt) ?? [];
        for (const option of optionsToDelete) {
            const { result, message } = await this.productOptionService.delete(ctx, option.id);
            if (result === DeletionResult.NOT_DELETED) {
                return { result, message };
            }
        }

        const hasOptionsWhichAreInUse = await this.groupOptionsAreInUse(ctx, optionGroup);
        if (hasOptionsWhichAreInUse > 0) {
            // soft delete
            optionGroup.deletedAt = new Date();
            await this.connection.getRepository(ctx, ProductOptionGroup).save(optionGroup, { reload: false });
        } else {
            // hard delete
            await this.connection.getRepository(ctx, ProductOptionGroup).remove(optionGroup);
        }
        await this.eventBus.publish(new ProductOptionGroupEvent(ctx, deletedOptionGroup, 'deleted', id));
        return {
            result: DeletionResult.DELETED,
        };
    }

    /**
     * The groups with the given ids which can be read in the context (see
     * applyReadableOptionGroupFilter()). The options are loaded too.
     */
    private async findReadableByIds(ctx: RequestContext, ids: ID[]): Promise<ProductOptionGroup[]> {
        if (!ids.length) {
            return [];
        }
        const groups = await this.connection.getRepository(ctx, ProductOptionGroup).find({
            where: { id: In(ids) },
            relations: { options: true },
        });
        if (!groups.length) {
            return groups;
        }
        const qb = this.connection
            .getRepository(ctx, ProductOptionGroup)
            .createQueryBuilder('readableGroup')
            .select('readableGroup.id')
            .where('readableGroup.id IN (:...readableGroupIds)', {
                readableGroupIds: groups.map(group => group.id),
            });
        const readable = await applyReadableOptionGroupFilter(ctx, qb, 'readableGroup').getMany();
        return groups.filter(group => readable.some(r => idsAreEqual(r.id, group.id)));
    }

    private async getReadableGroupOrThrow(
        ctx: RequestContext,
        id: ID,
        options: VendureFindOneOptions<ProductOptionGroup> = {},
    ): Promise<ProductOptionGroup> {
        const group = await this.connection.getEntityOrThrow(ctx, ProductOptionGroup, id, options);
        if (!(await isOptionGroupReadable(ctx, this.connection, group))) {
            throw new EntityNotFoundError('ProductOptionGroup', id);
        }
        return group;
    }

    private async groupOptionsAreInUse(ctx: RequestContext, productOptionGroup: ProductOptionGroup) {
        return this.connection
            .getRepository(ctx, ProductVariant)
            .createQueryBuilder('variant')
            .leftJoin('variant.options', 'option')
            .where('option.groupId = :groupId', { groupId: productOptionGroup.id })
            .getCount();
    }
}
