import { RequestContext } from '../../api/common/request-context';
import { Administrator } from '../../entity/administrator/administrator.entity';
import { User } from '../../entity/user/user.entity';
import { VendureEvent } from '../vendure-event';

/**
 * @description
 * This event is fired when the {@link NativeAuthenticationStrategy} invites an Administrator who
 * was created without a password, and again each time the invite is resent.
 *
 * The `verificationToken` of the User's {@link NativeAuthenticationMethod} goes into the invite link.
 * The `acceptAdministratorInvite` mutation takes that token and a password of the
 * Administrator's choosing. A resent invite carries a new token, and the previous one stops working.
 *
 * The EmailPlugin's `adminInviteHandler` sends the invite email. Without the EmailPlugin, or
 * another handler for this event, the invite is created but nobody receives it.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 3.9.0
 */
export class AdministratorInvitedEvent extends VendureEvent {
    constructor(
        public ctx: RequestContext,
        public administrator: Administrator,
        public user: User,
        /**
         * The Administrator who sent the invite, if the request was made by one.
         */
        public invitedBy: Administrator | undefined,
        /**
         * When the invite link stops working, based on the `verificationTokenDuration` auth option.
         */
        public expiresAt: Date,
    ) {
        super();
    }
}
