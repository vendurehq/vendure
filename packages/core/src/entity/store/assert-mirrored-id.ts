import { ID } from '@vendure/common/lib/shared-types';

/**
 * While Channel still exists, every Store, Market and SalesChannel mirrors a Channel and takes its
 * primary key. A row saved without one would take the next value of its table's counter, which a
 * later Channel's id, and so its mirror row, could then collide with.
 *
 * @internal
 */
export function assertMirroredId(entityName: string, id: ID | undefined): void {
    if (id == null) {
        throw new Error(
            `A ${entityName} can't be created on its own yet: create a Channel, which writes its ` +
                `Store, Market and SalesChannel with the Channel's id.`,
        );
    }
}
