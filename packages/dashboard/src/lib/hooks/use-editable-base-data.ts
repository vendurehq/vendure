import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { canEditBaseData } from '@/vdb/utils/editable-base-data.js';
import { RoleScope } from '@/vdb/utils/scope-permissions.js';
import { useMemo } from 'react';

/**
 * @description
 * What {@link useEditableBaseData} returns.
 *
 * @docsCategory hooks
 * @docsPage useEditableBaseData
 * @since 4.0.0
 */
export interface EditableBaseData {
    /** True if the base data may be edited in the active scope. */
    isEditable: boolean;
    /** True if the base data is shown read-only: the opposite of `isEditable`. */
    isReadOnly: boolean;
    /** The owner of the entity, to name it next to the read-only fields. */
    owner: RoleScope | null | undefined;
}

/**
 * @description
 * Decides whether the base data of an owned entity, such as a Product, Collection or Facet, may be
 * edited in the active scope. Only the owner may edit it, or an administrator whose global role
 * assignment grants one of the `permissions`: the server's rule. Other scopes may still set the
 * per-Store values, such as the Store-scoped custom fields, prices and stock.
 *
 * A new entity, whose `owner` is undefined, is always editable.
 *
 * @example
 * ```tsx
 * const { isReadOnly, owner } = useEditableBaseData(entity?.owner, ['UpdateCatalog', 'UpdateProduct']);
 *
 * <Input {...field} disabled={isReadOnly} />
 * ```
 *
 * @docsCategory hooks
 * @docsPage useEditableBaseData
 * @docsWeight 0
 * @since 4.0.0
 */
export function useEditableBaseData(
    owner: RoleScope | null | undefined,
    permissions: readonly string[],
): EditableBaseData {
    const { scope } = useScope();
    const { scopes } = useAuth();
    const globalPermissions = scopes?.global;
    // The permissions are usually an inline array, so they are compared by value
    const permissionsKey = permissions.join(',');
    return useMemo(() => {
        const isEditable = canEditBaseData({
            owner,
            scope,
            globalPermissions: globalPermissions ?? [],
            permissions: permissionsKey ? permissionsKey.split(',') : [],
        });
        return { isEditable, isReadOnly: !isEditable, owner };
    }, [owner, scope, globalPermissions, permissionsKey]);
}
