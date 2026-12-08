import { Injectable } from '@nestjs/common';
import {
    ConfigurableOperationDefinition,
    CreateShippingMethodInput,
    DeletionResponse,
    DeletionResult,
    Permission,
    UpdateShippingMethodInput,
} from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { In, IsNull, Not } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { EntityNotFoundError, UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { Translated } from '../../common/types/locale-types';
import { assertFound } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { Logger } from '../../config/logger/vendure-logger';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { ShippingMethodTranslation } from '../../entity/shipping-method/shipping-method-translation.entity';
import { ShippingMethod } from '../../entity/shipping-method/shipping-method.entity';
import { EventBus } from '../../event-bus';
import { ShippingMethodEvent } from '../../event-bus/events/shipping-method-event';
import { ConfigArgService } from '../helpers/config-arg/config-arg.service';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import {
    OwnerAccessChecker,
    STORE_OR_SELLER_OWNED,
} from '../helpers/owner-access-checker/owner-access-checker';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import { changeOwner } from '../helpers/utils/owner-assignment';
import { getReadableOwners, readsEveryOwner } from '../helpers/utils/owner-scope';

/**
 * @description
 * Contains methods relating to {@link ShippingMethod} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class ShippingMethodService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private listQueryBuilder: ListQueryBuilder,
        private configArgService: ConfigArgService,
        private translatableSaver: TranslatableSaver,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private translator: TranslatorService,
        private ownerAccessChecker: OwnerAccessChecker,
    ) {}

    /** @internal */
    async initShippingMethods() {
        if (this.configService.shippingOptions.fulfillmentHandlers.length === 0) {
            throw new Error(
                'No FulfillmentHandlers were found.' +
                    ' Please ensure the VendureConfig.shippingOptions.fulfillmentHandlers array contains at least one FulfillmentHandler.',
            );
        }
        await this.verifyShippingMethods();
    }

    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<ShippingMethod>,
        relations: RelationPaths<ShippingMethod> = [],
    ): Promise<PaginatedList<Translated<ShippingMethod>>> {
        return this.listQueryBuilder
            .build(ShippingMethod, options, {
                relations,
                where: { deletedAt: IsNull() },
                owners: getReadableOwners(ctx),
                orderBy: options?.sort ? undefined : { createdAt: 'ASC' },
                ctx,
            })
            .getManyAndCount()
            .then(([items, totalItems]) => ({
                items: items.map(i => this.translator.translate(i, ctx)),
                totalItems,
            }));
    }

    async findOne(
        ctx: RequestContext,
        shippingMethodId: ID,
        includeDeleted = false,
        relations: RelationPaths<ShippingMethod> = [],
        filterOnChannel?: boolean,
    ): Promise<Translated<ShippingMethod> | undefined> {
        let shippingMethod: ShippingMethod | undefined | null;
        // Omitted, the read is an Admin API read, which in a global context is not limited to a
        // Store. `true` is for pricing, which uses the methods of the context's Store and the
        // Sellers' methods, which ship only their Seller's lines.
        const unscoped = filterOnChannel === false || (filterOnChannel == null && readsEveryOwner(ctx));
        const owners = unscoped
            ? undefined
            : filterOnChannel
              ? ([{ kind: 'store', storeId: ctx.storeId }, { kind: 'global' }] as const)
              : getReadableOwners(ctx);

        if (!owners) {
            shippingMethod = await this.connection.getRepository(ctx, ShippingMethod).findOne({
                where: {
                    id: shippingMethodId,
                    ...(includeDeleted ? {} : { deletedAt: IsNull() }),
                },
                relations: findOptionsArrayToObject<ShippingMethod>(relations),
            });
        } else {
            shippingMethod = await this.connection.findOneOwnedBy(
                ctx,
                ShippingMethod,
                shippingMethodId,
                owners,
                {
                    relations,
                    ...(includeDeleted === false ? { where: { deletedAt: IsNull() } } : {}),
                },
            );
            if (!shippingMethod && filterOnChannel === true) {
                shippingMethod = await this.connection.getRepository(ctx, ShippingMethod).findOne({
                    where: {
                        id: shippingMethodId,
                        ownerSellerId: Not(IsNull()),
                        ...(includeDeleted ? {} : { deletedAt: IsNull() }),
                    },
                    relations: findOptionsArrayToObject<ShippingMethod>(relations),
                });
            }
        }

        return (shippingMethod && this.translator.translate(shippingMethod, ctx)) ?? undefined;
    }

    async create(ctx: RequestContext, input: CreateShippingMethodInput): Promise<Translated<ShippingMethod>> {
        const owner = await this.ownerAccessChecker.resolveCreateOwner(
            ctx,
            input.owner,
            [Permission.CreateShippingMethod, Permission.CreateSettings],
            STORE_OR_SELLER_OWNED,
        );
        this.assertAvailableToSellersAllowed(owner.ownerSellerId, input.availableToSellers);
        const shippingMethod = await this.translatableSaver.create({
            ctx,
            input: omit(input, ['owner', 'availableToSellers']),
            entityType: ShippingMethod,
            translationType: ShippingMethodTranslation,
            beforeSave: method => {
                method.fulfillmentHandlerCode = this.ensureValidFulfillmentHandlerCode(
                    method.code,
                    input.fulfillmentHandler,
                );
                method.checker = this.configArgService.parseInput(
                    'ShippingEligibilityChecker',
                    input.checker,
                );
                method.calculator = this.configArgService.parseInput('ShippingCalculator', input.calculator);
                method.availableToSellers = input.availableToSellers ?? false;
                method.ownerStoreId = owner.ownerStoreId;
                method.ownerSellerId = owner.ownerSellerId;
            },
        });
        const shippingMethodWithRelations = await this.customFieldRelationService.updateRelations(
            ctx,
            ShippingMethod,
            input,
            shippingMethod,
        );
        await this.eventBus.publish(
            new ShippingMethodEvent(ctx, shippingMethodWithRelations, 'created', input),
        );
        return this.findSaved(ctx, shippingMethod.id);
    }

    async update(ctx: RequestContext, input: UpdateShippingMethodInput): Promise<Translated<ShippingMethod>> {
        const shippingMethod = await this.findOne(ctx, input.id);
        if (!shippingMethod) {
            throw new EntityNotFoundError('ShippingMethod', input.id);
        }
        const permissions = [Permission.UpdateShippingMethod, Permission.UpdateSettings];
        await this.ownerAccessChecker.assertCanUpdate(ctx, {
            owner: shippingMethod,
            entityType: ShippingMethod,
            entity: shippingMethod,
            input: omit(input, ['owner']),
            storeFields: [],
            currentValues: { fulfillmentHandler: shippingMethod.fulfillmentHandlerCode },
            permissions,
        });
        if (input.owner) {
            await this.ownerAccessChecker.assertCanEdit(ctx, shippingMethod, permissions);
        }
        this.assertAvailableToSellersAllowed(
            input.owner ? input.owner.sellerId : shippingMethod.ownerSellerId,
            input.availableToSellers ?? shippingMethod.availableToSellers,
        );
        const updatedShippingMethod = await this.translatableSaver.update({
            ctx,
            input: omit(input, ['checker', 'calculator', 'owner', 'availableToSellers']),
            entityType: ShippingMethod,
            translationType: ShippingMethodTranslation,
            beforeSave: sm => {
                if (input.availableToSellers != null) {
                    sm.availableToSellers = input.availableToSellers;
                }
                if (input.checker) {
                    sm.checker = this.configArgService.parseInput(
                        'ShippingEligibilityChecker',
                        input.checker,
                        shippingMethod.checker ?? undefined,
                    );
                }
                if (input.calculator) {
                    sm.calculator = this.configArgService.parseInput(
                        'ShippingCalculator',
                        input.calculator,
                        shippingMethod.calculator ?? undefined,
                    );
                }
                if (input.fulfillmentHandler) {
                    sm.fulfillmentHandlerCode = this.ensureValidFulfillmentHandlerCode(
                        sm.code ?? shippingMethod.code,
                        input.fulfillmentHandler,
                    );
                }
            },
        });
        await this.customFieldRelationService.updateRelations(
            ctx,
            ShippingMethod,
            input,
            updatedShippingMethod,
        );
        const previousOwner = await changeOwner(
            ctx,
            {
                connection: this.connection,
                ownerAccessChecker: this.ownerAccessChecker,
            },
            ShippingMethod,
            shippingMethod,
            input.owner,
            permissions,
        );
        // The reloaded entity, as `updatedShippingMethod` has `null` for every nullable column the
        // input left out (see TranslatableSaver.update()).
        const updated = await this.findSaved(
            ctx,
            shippingMethod.id,
            this.customFieldRelationService.getRelationPathsInInput(
                ShippingMethod,
                input,
            ) as RelationPaths<ShippingMethod>,
        );
        await this.eventBus.publish(new ShippingMethodEvent(ctx, updated, 'updated', input, previousOwner));
        return updated;
    }

    async softDelete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const shippingMethod = await this.connection.getEntityOrThrow(ctx, ShippingMethod, id, {
            owners: getReadableOwners(ctx),
            where: { deletedAt: IsNull() },
        });
        await this.ownerAccessChecker.assertCanEdit(ctx, shippingMethod, [
            Permission.DeleteShippingMethod,
            Permission.DeleteSettings,
        ]);
        shippingMethod.deletedAt = new Date();
        await this.connection.getRepository(ctx, ShippingMethod).save(shippingMethod, { reload: false });
        await this.eventBus.publish(new ShippingMethodEvent(ctx, shippingMethod, 'deleted', id));
        return {
            result: DeletionResult.DELETED,
        };
    }

    private assertAvailableToSellersAllowed(ownerSellerId: ID | null | undefined, value?: boolean | null) {
        if (ownerSellerId != null && value) {
            throw new UserInputError('error.shipping-method-seller-owned-not-available-to-sellers');
        }
    }

    /** The saved ShippingMethod, even if its owner has taken it out of the context's Channel. */
    private async findSaved(
        ctx: RequestContext,
        id: ID,
        relations: RelationPaths<ShippingMethod> = [],
    ): Promise<Translated<ShippingMethod>> {
        return (
            (await this.findOne(ctx, id, false, relations)) ??
            assertFound(this.findOne(ctx, id, false, relations, false))
        );
    }

    getShippingEligibilityCheckers(ctx: RequestContext): ConfigurableOperationDefinition[] {
        return this.configArgService
            .getDefinitions('ShippingEligibilityChecker')
            .map(x => x.toGraphQlType(ctx));
    }

    getShippingCalculators(ctx: RequestContext): ConfigurableOperationDefinition[] {
        return this.configArgService.getDefinitions('ShippingCalculator').map(x => x.toGraphQlType(ctx));
    }

    getFulfillmentHandlers(ctx: RequestContext): ConfigurableOperationDefinition[] {
        return this.configArgService.getDefinitions('FulfillmentHandler').map(x => x.toGraphQlType(ctx));
    }

    /**
     * @description
     * The ShippingMethods of the context's Store, and, since 4.0.0, those of the given Sellers: the
     * Sellers of an Order's lines, whose methods ship only their own lines.
     */
    async getActiveShippingMethods(ctx: RequestContext, sellerIds: ID[] = []): Promise<ShippingMethod[]> {
        const relations = { customFields: true };
        const shippingMethods = await this.connection.findOwnedBy(
            ctx,
            ShippingMethod,
            [{ kind: 'store', storeId: ctx.storeId }, { kind: 'global' }],
            {
                where: { deletedAt: IsNull() },
                relations,
            },
        );
        const sellerMethods = sellerIds.length
            ? await this.connection.getRepository(ctx, ShippingMethod).find({
                  where: { ownerSellerId: In(sellerIds), deletedAt: IsNull() },
                  relations,
              })
            : [];
        return [...shippingMethods, ...sellerMethods].map(m => this.translator.translate(m, ctx));
    }

    /**
     * Ensures that all ShippingMethods have a valid fulfillmentHandlerCode
     */
    private async verifyShippingMethods() {
        const activeShippingMethods = await this.connection.rawConnection.getRepository(ShippingMethod).find({
            where: { deletedAt: IsNull() },
        });
        for (const method of activeShippingMethods) {
            const handlerCode = method.fulfillmentHandlerCode;
            const verifiedHandlerCode = this.ensureValidFulfillmentHandlerCode(method.code, handlerCode);
            if (handlerCode !== verifiedHandlerCode) {
                method.fulfillmentHandlerCode = verifiedHandlerCode;
                await this.connection.rawConnection.getRepository(ShippingMethod).save(method);
            }
        }
    }

    private ensureValidFulfillmentHandlerCode(
        shippingMethodCode: string,
        fulfillmentHandlerCode: string,
    ): string {
        const { fulfillmentHandlers } = this.configService.shippingOptions;
        let handler = fulfillmentHandlers.find(h => h.code === fulfillmentHandlerCode);
        if (!handler) {
            handler = fulfillmentHandlers[0];
            Logger.error(
                `The ShippingMethod "${shippingMethodCode}" references an invalid FulfillmentHandler.\n` +
                    `The FulfillmentHandler with code "${fulfillmentHandlerCode}" was not found. Using "${handler.code}" instead.`,
            );
        }
        return handler.code;
    }
}
