import { Injectable } from '@nestjs/common';
import {
    EntityMetadata,
    EntitySubscriberInterface,
    InsertEvent,
    QueryRunner,
    RemoveEvent,
    SoftRemoveEvent,
    UpdateEvent,
} from 'typeorm';

import { RequestContext } from '../api/common/request-context';
import { UserInputError } from '../common/error/errors';
import { ConfigService } from '../config/config.service';
import { EntityInterceptor, EntityInterceptorContext } from '../config/entity/entity-interceptor';
import { VendureEntity } from '../entity/base/base.entity';

import { TransactionWrapper } from './transaction-wrapper';
import { TransactionalConnection } from './transactional-connection';

@Injectable()
export class EntityInterceptorSubscriber implements EntitySubscriberInterface {
    constructor(
        connection: TransactionalConnection,
        private configService: ConfigService,
        private transactionWrapper: TransactionWrapper,
    ) {
        connection.rawConnection.subscribers.push(this);
    }

    async beforeInsert(event: InsertEvent<any>) {
        if (event.entity === undefined) {
            return;
        }
        await this.intercept(event.queryRunner, event.metadata, (interceptor, ctx, context) =>
            interceptor.willCreate?.(ctx, event.entity, context),
        );
    }

    async beforeUpdate(event: UpdateEvent<any>) {
        // TypeORM only sets databaseEntity for save(), so a QueryBuilder update is left out.
        const { entity, databaseEntity } = event;
        if (entity === undefined || databaseEntity === undefined) {
            return;
        }
        const changedFields = [
            ...event.updatedColumns.map(column => column.propertyPath),
            ...event.updatedRelations.map(relation => relation.propertyPath),
        ];
        const isSoftDelete = changedFields.includes('deletedAt') && entity.deletedAt != null;
        await this.intercept(event.queryRunner, event.metadata, (interceptor, ctx, context) =>
            isSoftDelete
                ? interceptor.willDelete?.(ctx, entity as VendureEntity, context)
                : interceptor.willUpdate?.(ctx, entity as VendureEntity, {
                      ...context,
                      before: databaseEntity,
                      changedFields,
                  }),
        );
    }

    async beforeRemove(event: RemoveEvent<any> | SoftRemoveEvent<any>) {
        if (event.entity === undefined) {
            return;
        }
        await this.intercept(event.queryRunner, event.metadata, (interceptor, ctx, context) =>
            interceptor.willDelete?.(ctx, event.entity, context),
        );
    }

    async beforeSoftRemove(event: SoftRemoveEvent<any>) {
        await this.beforeRemove(event);
    }

    private async intercept(
        queryRunner: QueryRunner,
        metadata: EntityMetadata,
        callHook: (
            interceptor: EntityInterceptor,
            ctx: RequestContext,
            context: EntityInterceptorContext,
        ) => Promise<void | string> | void | string,
    ) {
        const transaction = this.transactionWrapper.getRunningTransaction(queryRunner);
        if (!transaction) {
            return;
        }
        const { ctx, apiInput } = transaction;
        const interceptors = this.configService.entityOptions.entityInterceptors.filter(interceptor =>
            interceptor.entities.some(
                entityType => entityType === metadata.target || entityType.isPrototypeOf(metadata.target),
            ),
        );
        for (const interceptor of interceptors) {
            const rejection = await callHook(interceptor, ctx, { apiInput });
            if (rejection) {
                throw new UserInputError(rejection);
            }
        }
    }
}
