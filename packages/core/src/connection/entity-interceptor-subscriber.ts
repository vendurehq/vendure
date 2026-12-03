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
import { EntityInterceptor } from '../config/entity/entity-interceptor';
import { VendureEntity } from '../entity/base/base.entity';

import { TransactionWrapper } from './transaction-wrapper';
import { TransactionalConnection } from './transactional-connection';

type CallHook = (
    interceptor: EntityInterceptor,
    ctx: RequestContext,
) => Promise<void | string> | void | string;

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
        await this.intercept(event.queryRunner, event.metadata, (interceptor, ctx) =>
            interceptor.willCreate?.(ctx, event.entity),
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
        await this.intercept(event.queryRunner, event.metadata, (interceptor, ctx) =>
            interceptor.willUpdate?.(ctx, entity as VendureEntity, { before: databaseEntity, changedFields }),
        );
    }

    async beforeRemove(event: RemoveEvent<any>) {
        await this.beforeDelete(event);
    }

    async beforeSoftRemove(event: SoftRemoveEvent<any>) {
        await this.beforeDelete(event);
    }

    private async beforeDelete(event: RemoveEvent<any> | SoftRemoveEvent<any>) {
        if (event.entity === undefined) {
            return;
        }
        await this.intercept(event.queryRunner, event.metadata, (interceptor, ctx) =>
            interceptor.willDelete?.(ctx, event.entity),
        );
    }

    private async intercept(queryRunner: QueryRunner, metadata: EntityMetadata, callHook: CallHook) {
        const ctx = this.transactionWrapper.getRequestContext(queryRunner);
        const target = metadata.target;
        if (!ctx || typeof target !== 'function') {
            return;
        }
        const interceptors = this.configService.entityOptions.entityInterceptors.filter(interceptor =>
            interceptor.entities.some(
                entityType => entityType === target || target.prototype instanceof entityType,
            ),
        );
        for (const interceptor of interceptors) {
            const rejection = await callHook(interceptor, ctx);
            if (rejection) {
                throw new UserInputError(rejection);
            }
        }
    }
}
