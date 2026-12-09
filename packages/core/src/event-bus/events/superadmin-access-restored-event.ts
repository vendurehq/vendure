import { RequestContext } from '../../api/common/request-context';
import { Administrator } from '../../entity/administrator/administrator.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired when SuperAdmin access was restored from the server with
 * {@link AdministratorService.restoreSuperAdminAccess}, which the `vendure superadmin restore`
 * command calls. No Administrator made the change, so `ctx` has no active user.
 *
 * Subscribe to it to record or report a recovery, for example to alert the operators of a store.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class SuperAdminAccessRestoredEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public administrator: Administrator,
        /** True when no User had the identifier, so a new Administrator was created. */
        public created: boolean,
    ) {
        super();
    }
}
