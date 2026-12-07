import { Injectable } from '@nestjs/common';
import {
    CreateCustomerGroupInput,
    CustomerGroupListOptions,
    CustomerListOptions,
    DeletionResponse,
    DeletionResult,
    HistoryEntryType,
    MutationAddCustomersToGroupArgs,
    MutationRemoveCustomersFromGroupArgs,
    UpdateCustomerGroupInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { EntityNotFoundError, UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { assertFound, idsAreEqual } from '../../common/utils';
import { EntityInterceptorRejection } from '../../connection/entity-interceptor-runner';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { CustomerGroup } from '../../entity/customer-group/customer-group.entity';
import { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import { Customer } from '../../entity/customer/customer.entity';
import { EventBus } from '../../event-bus/event-bus';
import { CustomerGroupChangeEvent } from '../../event-bus/events/customer-group-change-event';
import { CustomerGroupEvent } from '../../event-bus/events/customer-group-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { restrictToVisibleCustomers } from '../helpers/customer-store-link/customer-visibility';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { patchEntity } from '../helpers/utils/patch-entity';
import { getActivePoolId, getReadPoolId } from '../helpers/utils/pool-scope';

import { HistoryService } from './history.service';

/**
 * @description
 * Contains methods relating to {@link CustomerGroup} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class CustomerGroupService {
    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private historyService: HistoryService,
        private eventBus: EventBus,
        private customFieldRelationService: CustomFieldRelationService,
    ) {}

    async findAll(
        ctx: RequestContext,
        options?: CustomerGroupListOptions,
        relations: RelationPaths<CustomerGroup> = [],
    ): Promise<PaginatedList<CustomerGroup>> {
        return this.listQueryBuilder
            .build(CustomerGroup, options, {
                ctx,
                relations,
            })
            .getManyAndCount()
            .then(([items, totalItems]) => ({ items, totalItems }));
    }

    /**
     * @description
     * Returns the CustomerGroup with the given id, if it is in the pool the context reads: the
     * pool of the active Store, or any pool in a global context.
     */
    findOne(
        ctx: RequestContext,
        customerGroupId: ID,
        relations: RelationPaths<CustomerGroup> = [],
    ): Promise<CustomerGroup | undefined> {
        return this.connection.findOneInPool(ctx, CustomerGroup, customerGroupId, {
            relations: relations ?? [],
        });
    }

    /**
     * @description
     * Returns a {@link PaginatedList} of all the Customers in the group.
     */
    async getGroupCustomers(
        ctx: RequestContext,
        customerGroupId: ID,
        options?: CustomerListOptions,
    ): Promise<PaginatedList<Customer>> {
        // A group's members are in the group's pool, so the pool filter also hides the members of
        // a group in another pool. The members follow the visibility rule of the customer list.
        const qb = this.listQueryBuilder
            .build(Customer, options, { ctx })
            .leftJoin('customer.groups', 'group')
            .andWhere('group.id = :groupId', { groupId: customerGroupId })
            .andWhere('customer.deletedAt IS NULL', { groupId: customerGroupId });
        return restrictToVisibleCustomers(ctx, qb, 'customer')
            .getManyAndCount()
            .then(([items, totalItems]) => ({ items, totalItems }));
    }

    /**
     * @description
     * Creates a CustomerGroup in the pool of the active Store, or in `input.poolId`, which only a
     * global context may set to another pool.
     */
    async create(ctx: RequestContext, input: CreateCustomerGroupInput): Promise<CustomerGroup> {
        const { poolId: inputPoolId, ...groupInput } = input;
        const poolId = await this.getPoolIdForNewGroup(ctx, inputPoolId ?? undefined);
        const customerGroup = new CustomerGroup({ ...groupInput, poolId });
        // Checked before the group is saved, so that a refused Customer leaves no group behind.
        const customers = await this.getCustomersFromIds(ctx, input.customerIds ?? [], poolId);

        const newCustomerGroup = await this.connection.getRepository(ctx, CustomerGroup).save(customerGroup);
        if (customers.length) {
            for (const customer of customers) {
                customer.groups = [...(customer.groups || []), newCustomerGroup];
                await this.historyService.createHistoryEntryForCustomer({
                    ctx,
                    customerId: customer.id,
                    type: HistoryEntryType.CUSTOMER_ADDED_TO_GROUP,
                    data: {
                        groupName: customerGroup.name,
                    },
                });
            }
            await this.connection.getRepository(ctx, Customer).save(customers);
        }
        const savedCustomerGroup = await assertFound(this.findOne(ctx, newCustomerGroup.id));
        await this.customFieldRelationService.updateRelations(ctx, CustomerGroup, input, savedCustomerGroup);
        await this.eventBus.publish(new CustomerGroupEvent(ctx, savedCustomerGroup, 'created', input));
        return assertFound(this.findOne(ctx, savedCustomerGroup.id));
    }

    async update(ctx: RequestContext, input: UpdateCustomerGroupInput): Promise<CustomerGroup> {
        const customerGroup = await this.getGroupInPoolOrThrow(ctx, input.id);
        const updatedCustomerGroup = patchEntity(customerGroup, input);
        await this.connection.getRepository(ctx, CustomerGroup).save(updatedCustomerGroup, { reload: false });
        await this.customFieldRelationService.updateRelations(
            ctx,
            CustomerGroup,
            input,
            updatedCustomerGroup,
        );
        await this.eventBus.publish(new CustomerGroupEvent(ctx, customerGroup, 'updated', input));
        return assertFound(this.findOne(ctx, customerGroup.id));
    }

    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const group = await this.getGroupInPoolOrThrow(ctx, id);
        try {
            const deletedGroup = new CustomerGroup(group);
            await this.connection.getRepository(ctx, CustomerGroup).remove(group);
            await this.eventBus.publish(new CustomerGroupEvent(ctx, deletedGroup, 'deleted', id));
            return {
                result: DeletionResult.DELETED,
            };
        } catch (e: any) {
            if (e instanceof EntityInterceptorRejection) {
                throw e;
            }
            return {
                result: DeletionResult.NOT_DELETED,
                message: e.message,
            };
        }
    }

    async addCustomersToGroup(
        ctx: RequestContext,
        input: MutationAddCustomersToGroupArgs,
    ): Promise<CustomerGroup> {
        const group = await this.getGroupInPoolOrThrow(ctx, input.customerGroupId);
        const customers = await this.getCustomersFromIds(ctx, input.customerIds, group.poolId);
        for (const customer of customers) {
            if (!customer.groups.map(g => g.id).includes(input.customerGroupId)) {
                customer.groups.push(group);
                await this.historyService.createHistoryEntryForCustomer({
                    ctx,
                    customerId: customer.id,
                    type: HistoryEntryType.CUSTOMER_ADDED_TO_GROUP,
                    data: {
                        groupName: group.name,
                    },
                });
            }
        }

        await this.connection.getRepository(ctx, Customer).save(customers, { reload: false });
        await this.eventBus.publish(new CustomerGroupChangeEvent(ctx, customers, group, 'assigned'));

        return assertFound(this.findOne(ctx, group.id));
    }

    async removeCustomersFromGroup(
        ctx: RequestContext,
        input: MutationRemoveCustomersFromGroupArgs,
    ): Promise<CustomerGroup> {
        const group = await this.getGroupInPoolOrThrow(ctx, input.customerGroupId);
        const customers = await this.getCustomersFromIds(ctx, input.customerIds, group.poolId);
        for (const customer of customers) {
            if (!customer.groups.map(g => g.id).includes(input.customerGroupId)) {
                throw new UserInputError('error.customer-does-not-belong-to-customer-group');
            }
            customer.groups = customer.groups.filter(g => !idsAreEqual(g.id, group.id));
            await this.historyService.createHistoryEntryForCustomer({
                ctx,
                customerId: customer.id,
                type: HistoryEntryType.CUSTOMER_REMOVED_FROM_GROUP,
                data: {
                    groupName: group.name,
                },
            });
        }
        await this.connection.getRepository(ctx, Customer).save(customers, { reload: false });
        await this.eventBus.publish(new CustomerGroupChangeEvent(ctx, customers, group, 'removed'));
        return assertFound(this.findOne(ctx, group.id));
    }

    private async getGroupInPoolOrThrow(ctx: RequestContext, id: ID): Promise<CustomerGroup> {
        const group = await this.connection.findOneInPool(ctx, CustomerGroup, id);
        if (!group) {
            throw new EntityNotFoundError('CustomerGroup', id);
        }
        return group;
    }

    /**
     * The pool of a new group: the active pool, or the given one. A context which is not global
     * may only name its own pool, since it cannot read another.
     */
    private async getPoolIdForNewGroup(ctx: RequestContext, poolId: ID | undefined): Promise<ID> {
        if (poolId == null) {
            return getActivePoolId(ctx, this.connection);
        }
        const readPoolId = await getReadPoolId(ctx, this.connection);
        const pool =
            readPoolId == null || idsAreEqual(readPoolId, poolId)
                ? await this.connection.getRepository(ctx, CustomerPool).findOne({ where: { id: poolId } })
                : undefined;
        if (!pool) {
            throw new EntityNotFoundError('CustomerPool', poolId);
        }
        return pool.id;
    }

    /**
     * The Customers with the given ids which are visible in the context. A group holds only
     * Customers of its own pool, so a Customer of another pool is refused.
     */
    private async getCustomersFromIds(ctx: RequestContext, ids: ID[], poolId: ID): Promise<Customer[]> {
        if (ids.length === 0) {
            return new Array<Customer>();
        } // TypeORM throws error when list is empty
        const qb = this.connection
            .getRepository(ctx, Customer)
            .createQueryBuilder('customer')
            .leftJoinAndSelect('customer.groups', 'group')
            .where('customer.id IN (:...customerIds)', { customerIds: ids })
            .andWhere('customer.deletedAt is null');
        const customers = await restrictToVisibleCustomers(ctx, qb, 'customer').getMany();
        if (customers.some(customer => !idsAreEqual(customer.poolId, poolId))) {
            throw new UserInputError('error.customer-not-in-customer-group-pool');
        }
        return customers;
    }
}
