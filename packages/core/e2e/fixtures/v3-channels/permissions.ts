import { Permission } from '@vendure/common/lib/generated-types';

export const orderAdmin = [Permission.ReadOrder, Permission.UpdateOrder];
export const catalogAdmin = [Permission.ReadCatalog, Permission.UpdateCatalog];
/** Manages the catalog and reads its orders, such as an integration which syncs orders out. */
export const catalogAndOrderReader = [...catalogAdmin, Permission.ReadOrder];
