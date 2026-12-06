import { Injectable } from '@nestjs/common';
import {
    CreateGroupOptionInput,
    CreateProductOptionInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    UpdateProductOptionInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { IsNull } from 'typeorm';

import { RelationPaths } from '../../api';
import { RequestContext } from '../../api/common/request-context';
import { EntityNotFoundError, ListQueryOptions } from '../../common';
import { Instrument } from '../../common/instrument-decorator';
import { Translated } from '../../common/types/locale-types';
import { assertFound } from '../../common/utils';
import { Logger } from '../../config/logger/vendure-logger';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { ProductOptionGroup } from '../../entity/product-option-group/product-option-group.entity';
import { ProductOptionTranslation } from '../../entity/product-option/product-option-translation.entity';
import { ProductOption } from '../../entity/product-option/product-option.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { EventBus } from '../../event-bus';
import { ProductOptionEvent } from '../../event-bus/events/product-option-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker } from '../helpers/owner-access-checker/owner-access-checker';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import {
    applyReadableOptionGroupFilter,
    isOptionGroupReadable,
} from '../helpers/utils/option-group-readability';
import { assignToOwnerStoreChannel } from '../helpers/utils/owner-store-channel';

import { getStoreIdOfRead } from '../helpers/utils/owner-scope';
import { ChannelService } from './channel.service';

/**
 * @description
 * Contains methods relating to {@link ProductOption} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class ProductOptionService {
    constructor(
        private connection: TransactionalConnection,
        private translatableSaver: TranslatableSaver,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private translator: TranslatorService,
        private listQueryBuilder: ListQueryBuilder,
        private channelService: ChannelService,
        private ownerAccessChecker: OwnerAccessChecker,
    ) {}

    async findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<ProductOption>,
        groupId?: ID,
        relations?: RelationPaths<ProductOption>,
    ): Promise<PaginatedList<Translated<ProductOption>>> {
        // TODO(v4-channels P11-2): the option channel table stays as a filter next to the group's owner until Channel goes.
        const qb = this.listQueryBuilder.build(ProductOption, options, {
            entityAlias: 'option',
            ctx,
            channelId: getStoreIdOfRead(ctx),
            where: {
                deletedAt: IsNull(),
            },
            relations,
        });
        if (groupId) {
            // The options of one group are readable where the group is.
            const group = await this.connection
                .getRepository(ctx, ProductOptionGroup)
                .findOne({ where: { id: groupId }, loadEagerRelations: false });
            if (!group || !(await isOptionGroupReadable(ctx, this.connection, group))) {
                return { items: [], totalItems: 0 };
            }
            qb.andWhere('option.groupId = :groupId', { groupId });
        } else {
            // Otherwise an option is readable where its group is.
            qb.innerJoin('option.group', 'option_readable_group');
            applyReadableOptionGroupFilter(ctx, qb, 'option_readable_group');
        }
        const [items, totalItems] = await qb.getManyAndCount();
        return {
            items: items.map(option => this.translator.translate(option, ctx)),
            totalItems,
        };
    }

    findOne(
        ctx: RequestContext,
        id: ID,
        relations?: RelationPaths<ProductOption>,
    ): Promise<Translated<ProductOption> | undefined> {
        return this.findOneInChannel(ctx, id, relations ?? ['group']).then(async option => {
            if (!option || option.deletedAt || !(await this.groupIsReadable(ctx, option))) {
                return undefined;
            }
            return this.translator.translate(option, ctx);
        });
    }

    async create(
        ctx: RequestContext,
        group: ProductOptionGroup | ID,
        input: CreateGroupOptionInput | CreateProductOptionInput,
    ): Promise<Translated<ProductOption>> {
        // TODO(v4-channels P11-2): the option group channel table stays as a filter next to the owner filter until Channel goes.
        const productOptionGroup =
            group instanceof ProductOptionGroup
                ? group
                : await this.connection.getEntityOrThrow(ctx, ProductOptionGroup, group, {
                      channelId: getStoreIdOfRead(ctx),
                  });
        // A group passed in was just created, or already loaded by the caller.
        if (
            !(group instanceof ProductOptionGroup) &&
            !(await isOptionGroupReadable(ctx, this.connection, productOptionGroup))
        ) {
            throw new EntityNotFoundError('ProductOptionGroup', productOptionGroup.id);
        }
        // An option follows its group: only the group's owner, or a global admin, may add one.
        await this.ownerAccessChecker.assertCanEdit(ctx, productOptionGroup, [
            Permission.CreateCatalog,
            Permission.CreateProduct,
        ]);
        const option = await this.translatableSaver.create({
            ctx,
            input,
            entityType: ProductOption,
            translationType: ProductOptionTranslation,
            beforeSave: async po => {
                po.group = productOptionGroup;
                await this.channelService.assignToCurrentChannel(po, ctx);
                // An option is used where its group is.
                assignToOwnerStoreChannel(po, productOptionGroup.ownerStoreId);
            },
        });
        const optionWithRelations = await this.customFieldRelationService.updateRelations(
            ctx,
            ProductOption,
            input as CreateProductOptionInput,
            option,
        );
        await this.eventBus.publish(new ProductOptionEvent(ctx, optionWithRelations, 'created', input));
        return assertFound(this.findOne(ctx, option.id));
    }

    async update(ctx: RequestContext, input: UpdateProductOptionInput): Promise<Translated<ProductOption>> {
        // Only the group's owner, or a global admin, may edit the option's base data. Any Store
        // which reads the option may set its Store-scoped custom fields.
        const existing = await this.getReadableOptionOrThrow(ctx, input.id);
        await this.ownerAccessChecker.assertCanUpdate(ctx, {
            owner: existing.group,
            entityType: ProductOption,
            entity: existing,
            input,
            storeFields: [],
            permissions: [Permission.UpdateCatalog, Permission.UpdateProduct],
        });
        const option = await this.translatableSaver.update({
            ctx,
            input,
            entityType: ProductOption,
            translationType: ProductOptionTranslation,
        });
        await this.customFieldRelationService.updateRelations(ctx, ProductOption, input, option);
        await this.eventBus.publish(new ProductOptionEvent(ctx, option, 'updated', input));
        return assertFound(this.findOne(ctx, option.id));
    }

    /**
     * @description
     * Deletes a ProductOption.
     *
     * - If the ProductOption is used by any ProductVariants, the deletion will fail.
     * - If the ProductOption is used only by soft-deleted ProductVariants, the option will itself
     *   be soft-deleted.
     * - If the ProductOption is not used by any ProductVariant at all, it will be hard-deleted.
     */
    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const productOption = await this.getEditableOptionOrThrow(ctx, id, [
            Permission.DeleteCatalog,
            Permission.DeleteProduct,
        ]);
        const deletedProductOption = new ProductOption(productOption);
        const inUseByActiveVariants = await this.isInUse(ctx, productOption, 'active');
        if (0 < inUseByActiveVariants) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.product-option-used', {
                    code: productOption.code,
                    count: inUseByActiveVariants,
                }),
            };
        }
        const isInUseBySoftDeletedVariants = await this.isInUse(ctx, productOption, 'soft-deleted');
        if (0 < isInUseBySoftDeletedVariants) {
            // soft delete
            productOption.deletedAt = new Date();
            await this.connection.getRepository(ctx, ProductOption).save(productOption, { reload: false });
        } else {
            // hard delete
            try {
                await this.connection.getRepository(ctx, ProductOption).remove(productOption);
            } catch (e: any) {
                Logger.error(e.message, undefined, e.stack);
            }
        }
        await this.eventBus.publish(new ProductOptionEvent(ctx, deletedProductOption, 'deleted', id));
        return {
            result: DeletionResult.DELETED,
        };
    }

    private findOneInChannel(
        ctx: RequestContext,
        id: ID,
        relations: RelationPaths<ProductOption>,
    ): Promise<ProductOption | undefined> {
        // TODO(v4-channels P11-2): the option channel table stays as a filter next to the group's owner until Channel goes.
        return this.connection.findOneInChannel(ctx, ProductOption, id, getStoreIdOfRead(ctx), { relations });
    }

    /**
     * An option is readable where its group is.
     */
    private async groupIsReadable(ctx: RequestContext, option: ProductOption): Promise<boolean> {
        const group =
            option.group ??
            (await this.connection.getRepository(ctx, ProductOptionGroup).findOne({
                where: { id: option.groupId },
                loadEagerRelations: false,
            }));
        return !!group && isOptionGroupReadable(ctx, this.connection, group);
    }

    /**
     * Loads an option which can be read in the context, and checks that its group's owner, or a
     * global admin, is editing it.
     */
    private async getEditableOptionOrThrow(
        ctx: RequestContext,
        id: ID,
        permissions: Permission[],
    ): Promise<ProductOption> {
        const option = await this.getReadableOptionOrThrow(ctx, id);
        await this.ownerAccessChecker.assertCanEdit(ctx, option.group, permissions);
        return option;
    }

    /**
     * Loads an option, with its group and translations, which can be read in the context.
     */
    private async getReadableOptionOrThrow(ctx: RequestContext, id: ID): Promise<ProductOption> {
        const option = await this.findOneInChannel(ctx, id, ['group', 'translations']);
        if (!option || !option.group || !(await isOptionGroupReadable(ctx, this.connection, option.group))) {
            throw new EntityNotFoundError('ProductOption', id);
        }
        return option;
    }

    private async isInUse(
        ctx: RequestContext,
        productOption: ProductOption,
        variantState: 'active' | 'soft-deleted',
    ): Promise<number> {
        return this.connection
            .getRepository(ctx, ProductVariant)
            .createQueryBuilder('variant')
            .leftJoin('variant.options', 'option')
            .where(variantState === 'active' ? 'variant.deletedAt IS NULL' : 'variant.deletedAt IS NOT NULL')
            .andWhere('option.id = :id', { id: productOption.id })
            .getCount();
    }
}
