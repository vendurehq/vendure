import { Permission } from '@vendure/common/lib/generated-types';

export const orderAdmin = [Permission.ReadOrder, Permission.UpdateOrder];
export const catalogAdmin = [Permission.ReadCatalog, Permission.UpdateCatalog];
