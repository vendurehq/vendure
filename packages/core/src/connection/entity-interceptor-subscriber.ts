import { Injectable } from '@nestjs/common';
import {
    EntitySubscriberInterface,
    InsertEvent,
    RecoverEvent,
    RemoveEvent,
    SoftRemoveEvent,
    UpdateEvent,
} from 'typeorm';

import { EntityInterceptorRunner } from './entity-interceptor-runner';
import { TransactionalConnection } from './transactional-connection';

@Injectable()
export class EntityInterceptorSubscriber implements EntitySubscriberInterface {
    constructor(
        connection: TransactionalConnection,
        private runner: EntityInterceptorRunner,
    ) {
        if (runner.hasInterceptors) {
            connection.rawConnection.subscribers.push(this);
        }
    }

    async beforeInsert(event: InsertEvent<any>) {
        this.runner.warnOfWriteOutsideTransaction(event.queryRunner, event.metadata.target, 'insert');
        if (event.entity === undefined) {
            return;
        }
        await this.runner.willCreate(
            event.queryRunner,
            event.metadata.findInheritanceMetadata(event.entity).target,
            event.entity,
        );
    }

    async beforeUpdate(event: UpdateEvent<any>) {
        const { entity, databaseEntity, queryRunner } = event;
        const target = event.metadata.target;
        this.runner.warnOfWriteOutsideTransaction(queryRunner, target, 'update');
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
        await this.runner.willUpdate(queryRunner, event.metadata, entity, databaseEntity, changedFields);
    }

    async beforeRemove(event: RemoveEvent<any> | SoftRemoveEvent<any>) {
        const target = event.metadata.target;
        this.runner.warnOfWriteOutsideTransaction(event.queryRunner, target, 'delete');
        // TypeORM passes neither an entity nor an id for delete() and softDelete(), and only the id
        // for an orphaned row which save() deletes.
        const entity = event.entity ?? event.databaseEntity;
        if (entity !== undefined) {
            await this.runner.willDelete(event.queryRunner, target, entity);
        } else if (event.entityId !== undefined) {
            await this.runner.runDeleteHooks(
                event.manager,
                target,
                event.metadata.ensureEntityIdMap(event.entityId),
            );
        } else {
            this.runner.warnOfSkippedBulkWrite(event.queryRunner, target, 'delete');
        }
    }

    async beforeSoftRemove(event: SoftRemoveEvent<any>) {
        await this.beforeRemove(event);
    }

    async beforeRecover(event: RecoverEvent<any>) {
        const { entity, databaseEntity, queryRunner, metadata, manager } = event;
        const deleteDateColumn = metadata.deleteDateColumn;
        this.runner.warnOfWriteOutsideTransaction(queryRunner, metadata.target, 'update');
        // TypeORM passes no entity for restore(), and clears the delete date of the entity only
        // after this event.
        if (!deleteDateColumn) {
            return;
        }
        if (entity === undefined || databaseEntity === undefined) {
            this.runner.warnOfSkippedBulkWrite(queryRunner, metadata.target, 'update');
            return;
        }
        const recovered = manager.merge(metadata.target, manager.create(metadata.target), entity);
        deleteDateColumn.setEntityValue(recovered, null);
        await this.runner.willUpdate(queryRunner, metadata, recovered, databaseEntity, [
            deleteDateColumn.propertyPath,
        ]);
    }
}
