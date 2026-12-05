import { EntitySubscriberInterface, EventSubscriber, InsertEvent } from 'typeorm';

import { Store } from '../../../entity/store/store.entity';

/**
 * The row objects which the Store mirror is inserting. The guard below lets only these through.
 */
const mirrorRows = new WeakSet<object>();

/**
 * Marks row objects as written by the Store mirror, just before they are inserted.
 *
 * @internal
 */
export function markMirrorRows(rows: object[]): void {
    for (const row of rows) {
        mirrorRows.add(row);
    }
}

/**
 * @description
 * While Channel still exists, every Store mirrors a Channel and takes its primary key, and only
 * the Store mirror in the ChannelService creates Stores. This subscriber rejects any other insert
 * of a Store through TypeORM: `Repository.save()` or `insert()`
 * with an entity or a plain object, and query-builder inserts. Otherwise a row would take the next
 * value of its table's counter, which a later Channel's id, and so its mirror row, could then
 * collide with. On Postgres even an explicit id doesn't help, because `save()` leaves an
 * auto-increment id out of the INSERT.
 *
 * Raw SQL, and query-builder inserts with `callListeners(false)`, are not checked.
 *
 * @internal
 */
@EventSubscriber()
export class StoreMirrorInsertGuard implements EntitySubscriberInterface {
    beforeInsert(event: InsertEvent<any>): void {
        const target = event.metadata?.target;
        // A Market or SalesChannel needn't have its Channel's id (see Store.defaultMarket and
        // Store.defaultSalesChannel), so it may be inserted
        if (target !== Store) {
            return;
        }
        if (!event.entity || !mirrorRows.has(event.entity)) {
            const name = typeof target === 'function' ? target.name : String(target);
            throw new Error(
                `A ${name} can't be created on its own yet: create a Channel, which writes its ` +
                    `Store, Market and SalesChannel.`,
            );
        }
    }
}
