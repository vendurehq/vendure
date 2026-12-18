import { ModuleRef } from '@nestjs/core';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
    CreatePriceListEntryInput,
    DeletionResponse,
    MutationCreatePriceListArgs,
    MutationDeletePriceListArgs,
    MutationDeletePriceListEntriesArgs,
    MutationDeletePriceListsArgs,
    MutationSavePriceListEntryChangesArgs,
    MutationUpdatePriceListArgs,
    MutationUpsertPriceListEntriesArgs,
    Permission,
    PriceListTargetInput,
    QueryPriceListArgs,
    QueryPriceListEntriesArgs,
    QueryPriceListsArgs,
    QueryValidatePriceListEntryChangesArgs,
} from '@vendure/common/lib/generated-types';
import { PaginatedList } from '@vendure/common/lib/shared-types';
import { getGraphQlInputName } from '@vendure/common/lib/shared-utils';

import { UserInputError } from '../../../common/error/errors';
import { Injector } from '../../../common/injector';
import { ListQueryOptions } from '../../../common/types/common-types';
import { ConfigService } from '../../../config/config.service';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { BuyerTargetService } from '../../../service/services/buyer-target.service';
import {
    ValidatedPriceListEntryChanges,
    PriceListService,
    SavedPriceListEntryChanges,
} from '../../../service/services/price-list.service';
import { IdCodecService } from '../../common/id-codec.service';
import { RequestContext } from '../../common/request-context';
import { validateCustomFieldValue } from '../../common/validate-custom-field-value';
import { Allow } from '../../decorators/allow.decorator';
import { RelationPaths, Relations } from '../../decorators/relations.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

@Resolver('PriceList')
export class PriceListResolver {
    constructor(
        private priceListService: PriceListService,
        private buyerTargetService: BuyerTargetService,
        private idCodecService: IdCodecService,
        private configService: ConfigService,
        private moduleRef: ModuleRef,
    ) {}

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadPriceList)
    priceLists(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryPriceListsArgs,
        @Relations(PriceList) relations: RelationPaths<PriceList>,
    ): Promise<PaginatedList<PriceList>> {
        return this.priceListService.findAll(ctx, args.options || undefined, relations);
    }

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadPriceList)
    priceList(@Ctx() ctx: RequestContext, @Args() args: QueryPriceListArgs): Promise<PriceList | undefined> {
        return this.priceListService.findOne(ctx, args.id);
    }

    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadPriceList)
    priceListEntries(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryPriceListEntriesArgs,
        @Relations({ entity: PriceListEntry, omit: ['productVariant'] })
        relations: RelationPaths<PriceListEntry>,
    ): Promise<PaginatedList<PriceListEntry>> {
        return this.priceListService.findEntries(ctx, args.priceListId, args.options || undefined, relations);
    }

    @Query()
    @Allow(Permission.UpdateCatalog, Permission.UpdatePriceList)
    validatePriceListEntryChanges(
        @Ctx() ctx: RequestContext,
        @Args() args: QueryValidatePriceListEntryChangesArgs,
    ): Promise<ValidatedPriceListEntryChanges> {
        return this.priceListService.validateEntryChanges(ctx, args.input, entry =>
            this.validateEntryCustomFields(ctx, entry),
        );
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.CreateCatalog, Permission.CreatePriceList)
    createPriceList(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationCreatePriceListArgs,
    ): Promise<PriceList> {
        return this.priceListService.create(ctx, this.decodeTargetIds(args.input));
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateCatalog, Permission.UpdatePriceList)
    updatePriceList(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationUpdatePriceListArgs,
    ): Promise<PriceList> {
        return this.priceListService.update(ctx, this.decodeTargetIds(args.input));
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.DeleteCatalog, Permission.DeletePriceList)
    deletePriceList(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationDeletePriceListArgs,
    ): Promise<DeletionResponse> {
        return this.priceListService.delete(ctx, args.id);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.DeleteCatalog, Permission.DeletePriceList)
    deletePriceLists(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationDeletePriceListsArgs,
    ): Promise<DeletionResponse[]> {
        return this.priceListService.deleteMany(ctx, args.ids);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateCatalog, Permission.UpdatePriceList)
    upsertPriceListEntries(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationUpsertPriceListEntriesArgs,
    ): Promise<PriceListEntry[]> {
        return this.priceListService.upsertEntries(ctx, args.priceListId, args.entries);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateCatalog, Permission.UpdatePriceList)
    deletePriceListEntries(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationDeletePriceListEntriesArgs,
    ): Promise<DeletionResponse> {
        return this.priceListService.deleteEntries(ctx, args.priceListId, args.ids);
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.UpdateCatalog, Permission.UpdatePriceList)
    savePriceListEntryChanges(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationSavePriceListEntryChangesArgs,
    ): Promise<SavedPriceListEntryChanges> {
        return this.priceListService.saveEntryChanges(ctx, args.input, entry =>
            this.validateEntryCustomFields(ctx, entry),
        );
    }

    /**
     * The custom field interceptor processes only the custom fields of a mutation's own arguments,
     * and the entry of a change is nested in its input. So each entry gets the processing which
     * `upsertPriceListEntries` gives a CreatePriceListEntryInput: an explicit null takes the field's
     * default value, a non-nullable relation must be given, and each value is validated.
     */
    private async validateEntryCustomFields(ctx: RequestContext, entry: CreatePriceListEntryInput) {
        const configs = this.configService.customFields.PriceListEntry ?? [];
        const customFields = entry.customFields as Record<string, any> | null | undefined;
        for (const config of configs) {
            const name = getGraphQlInputName(config);
            if (customFields && customFields[name] === null && config.defaultValue !== undefined) {
                customFields[name] = config.defaultValue;
            }
            const isRequiredRelation =
                config.type === 'relation' && !config.list && config.nullable === false && !config.internal;
            if (isRequiredRelation && customFields?.[name] == null) {
                throw new UserInputError('error.field-invalid-non-nullable', { name: config.name });
            }
        }
        if (!customFields) {
            return;
        }
        const injector = new Injector(this.moduleRef);
        for (const [key, value] of Object.entries(customFields)) {
            const config = configs.find(c => getGraphQlInputName(c) === key);
            if (config) {
                await validateCustomFieldValue(config, value, injector, ctx);
            }
        }
    }

    /**
     * `targetId` is a String in the schema, because plugin types need not hold IDs. The ones which
     * are entity IDs are decoded here.
     */
    private decodeTargetIds<T extends { targets?: PriceListTargetInput[] | null }>(input: T): T {
        return {
            ...input,
            targets: input.targets?.map(target =>
                target.targetId && this.buyerTargetService.hasEntityIds(target.type)
                    ? { ...target, targetId: String(this.idCodecService.decode(target.targetId)) }
                    : target,
            ),
        };
    }
}
