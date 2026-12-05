import { Injectable } from '@nestjs/common';
import { EntitySubscriberInterface, InsertEvent, RemoveEvent, SoftRemoveEvent, UpdateEvent } from 'typeorm';

import { EntityInterceptorRunner } from './entity-interceptor-runner';
import { TransactionalConnection } from './transactional-connection';

@Injectable()
export class EntityInterceptorSubscriber implements EntitySubscriberInterface {
    constructor(
        connection: TransactionalConnection,
        private runner: EntityInterceptorRunner,
    ) {
        connection.rawConnection.subscribers.push(this);
    }

    async beforeInsert(event: InsertEvent<any>) {
        if (event.entity === undefined) {
            return;
        }
        await this.runner.willCreate(event.queryRunner, event.metadata.target, event.entity);
    }

    async beforeUpdate(event: UpdateEvent<any>) {
        const { entity, databaseEntity, queryRunner } = event;
        const target = event.metadata.target;
        // TypeORM only sets databaseEntity for save(). For update() it passes the set values as
        // the entity, and for the foreign key of a one-to-many relation which save() changes, no entity.
        if (entity === undefined || databaseEntity === undefined) {
            if (entity !== undefined) {
                this.runner.warnOfSkippedBulkWrite(queryRunner, target, 'update');
            }
            return;
        }
        const changedFields = [
            ...event.updatedColumns.map(column => column.propertyPath),
            ...event.updatedRelations.map(relation => relation.propertyPath),
        ];
        await this.runner.willUpdate(queryRunner, target, entity, databaseEntity, changedFields);
    }

    async beforeRemove(event: RemoveEvent<any> | SoftRemoveEvent<any>) {
        const target = event.metadata.target;
        // TypeORM passes no entity for delete() and softDelete(). For an orphaned row which save()
        // deletes, it passes only the stored row.
        const entity = event.entity ?? event.databaseEntity;
        if (entity === undefined) {
            this.runner.warnOfSkippedBulkWrite(event.queryRunner, target, 'delete');
            return;
        }
        await this.runner.willDelete(event.queryRunner, target, entity);
    }

    async beforeSoftRemove(event: SoftRemoveEvent<any>) {
        await this.beforeRemove(event);
    }
}
