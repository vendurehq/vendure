import { RequestContext } from '../../api/common/request-context';
import { Administrator } from '../../entity/administrator/administrator.entity';
import { User } from '../../entity/user/user.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired when an invited Administrator accepts their invite with the
 * `acceptAdministratorInvite` mutation, after their password is set and their User is verified.
 * It is not fired when an invite is completed by a password reset, or by an Administrator
 * setting the password with `updateAdministrator`.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 3.10.0
 */
export class AdministratorInviteAcceptedEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public administrator: Administrator,
        public user: User,
    ) {
        super();
    }
}
