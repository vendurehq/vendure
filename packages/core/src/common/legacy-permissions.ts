import { Permission } from '@vendure/common/lib/generated-types';

/**
 * The permissions of v3 which v4 has renamed, and their new names.
 *
 * @internal
 */
export const LEGACY_PERMISSIONS: ReadonlyMap<string, Permission> = new Map([
    ['CreateChannel', Permission.CreateStore],
    ['ReadChannel', Permission.ReadStore],
    ['UpdateChannel', Permission.UpdateStore],
    ['DeleteChannel', Permission.DeleteStore],
]);
