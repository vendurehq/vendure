import { Permission } from '@vendure/common/lib/generated-types';

import { CustomFieldConfig } from '../../config/custom-field/custom-field-types';

import { RequestContext } from './request-context';

/**
 * @description
 * Returns `true` if the active User may access the given custom field, based on its
 * `requiresPermission` and `public` settings. It does not check `readonly` or `internal`,
 * which are enforced separately.
 *
 * It returns `true` if the field has no `requiresPermission`, if the User has at least one of the
 * listed permissions on the active Channel, or if the request comes through the Shop API and the
 * field is `public`.
 *
 * @docsCategory custom-fields
 * @since 3.9.0
 */
export function userHasPermissionsOnCustomField(ctx: RequestContext, fieldDef: CustomFieldConfig) {
    if (ctx.apiType === 'shop' && fieldDef.public === true) {
        return true;
    }
    const requiresPermission = (fieldDef.requiresPermission as Permission[]) ?? [];
    const permissionsArray = Array.isArray(requiresPermission) ? requiresPermission : [requiresPermission];
    if (permissionsArray.length === 0) {
        return true;
    }
    return ctx.userHasPermissions(permissionsArray);
}
