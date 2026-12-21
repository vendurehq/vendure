import { RequestContext } from '../../api/common/request-context';
import { RoleAssignment } from '../../entity/role-assignment/role-assignment.entity';
import { User } from '../../entity/user/user.entity';
import type { RoleAssignmentPair } from '../../service/helpers/utils/role-assignment-scope';
import { VendureEntityEvent } from '../vendure-entity-event';

/**
 * @description
 * This event is fired whenever {@link RoleAssignment} rows of a {@link User} are created or
 * deleted, i.e. when a Role is granted to or revoked from the User at a scope: globally, in a
 * Store or for a Seller. One event covers one write for one User: the `entity` contains only
 * the rows which were added (`'created'`) or removed (`'deleted'`) by the write, and unchanged
 * assignments are not included. A write which changes nothing emits no event. The `input`
 * contains the `(roleId, scope)` pairs which were asked for, when the write named them.
 *
 * The event is keyed on the User rather than the Administrator, so it also covers API-key Users
 * and Administrators created via external authentication. It is emitted for grants made by an
 * actor or an authentication strategy (`assignRolesToUser` / `removeRolesFromUser`, the
 * `roleAssignments` and deprecated `roleIds` inputs of the administrator and API-key mutations,
 * SSO administrator creation, the bootstrap SuperAdmin seed). Deleting an Administrator, an API key, a Store, a
 * Seller or a Role emits `'deleted'` for the rows it removes. Rows written by
 * {@link migrateRoleAssignmentData} are not reported.
 *
 * Unlike most entity events, `entity` is an array, with one or more rows of the one User. A
 * write grants or revokes its Roles together, so it is one change of the User's permissions, and
 * subscribers such as the session cache react to it once and not once per row.
 *
 * This event replaces the `RoleChangeEvent` removed in v4.0.0, which was keyed on the
 * Administrator and could not express where a Role was granted.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class RoleAssignmentEvent extends VendureEntityEvent<RoleAssignment[], RoleAssignmentPair[]> {
    constructor(
        ctx: RequestContext,
        entity: RoleAssignment[],
        type: 'created' | 'deleted',
        public readonly user: User,
        input?: RoleAssignmentPair[],
    ) {
        super(entity, type, ctx, input);
    }
}
