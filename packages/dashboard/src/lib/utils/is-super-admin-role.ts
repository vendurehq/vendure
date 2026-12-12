/**
 * Whether a Role carries the `SuperAdmin` permission. Only the system SuperAdmin role can.
 * The Role has no Store scope: it is held in every Store or not at all, so the Dashboard shows
 * it as global.
 */
export function isSuperAdminRole(role: { permissions: readonly string[] } | undefined): boolean {
    return role?.permissions.includes('SuperAdmin') ?? false;
}
