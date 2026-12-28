import { OwnerKind, Permission, RoleAssignmentInput } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { Administrator, AdministratorService, RequestContext, Role, RoleService } from '@vendure/core';

import { ScenarioContext } from '../types';

export const STANDARD_STORE_MANAGER_PERMISSIONS: Permission[] = [
    Permission.CreateCatalog,
    Permission.ReadCatalog,
    Permission.UpdateCatalog,
    Permission.DeleteCatalog,
    Permission.CreateOrder,
    Permission.ReadOrder,
    Permission.UpdateOrder,
    Permission.DeleteOrder,
    Permission.CreateCustomer,
    Permission.ReadCustomer,
    Permission.UpdateCustomer,
    Permission.DeleteCustomer,
    Permission.CreateCustomerGroup,
    Permission.ReadCustomerGroup,
    Permission.UpdateCustomerGroup,
    Permission.DeleteCustomerGroup,
    Permission.CreatePromotion,
    Permission.ReadPromotion,
    Permission.UpdatePromotion,
    Permission.DeletePromotion,
    Permission.CreateShippingMethod,
    Permission.ReadShippingMethod,
    Permission.UpdateShippingMethod,
    Permission.DeleteShippingMethod,
    Permission.CreatePaymentMethod,
    Permission.ReadPaymentMethod,
    Permission.UpdatePaymentMethod,
    Permission.DeletePaymentMethod,
    Permission.CreateStockLocation,
    Permission.ReadStockLocation,
    Permission.UpdateStockLocation,
    Permission.DeleteStockLocation,
    Permission.ReadSettings,
    Permission.UpdateSettings,
    Permission.ReadCountry,
    Permission.ReadZone,
    Permission.ReadTaxRate,
    Permission.ReadTaxCategory,
    Permission.ReadAdministrator,
    Permission.CreatePriceList,
    Permission.ReadPriceList,
    Permission.UpdatePriceList,
    Permission.DeletePriceList,
    Permission.CreateListing,
    Permission.ReadListing,
    Permission.ApproveListing,
    Permission.UpdateListing,
    Permission.DeleteListing,
];

export const SELLER_OPERATOR_PERMISSIONS: Permission[] = [
    Permission.CreateCatalog,
    Permission.ReadCatalog,
    Permission.UpdateCatalog,
    Permission.DeleteCatalog,
    Permission.CreateOrder,
    Permission.ReadOrder,
    Permission.UpdateOrder,
    Permission.ReadCustomer,
    Permission.ReadPaymentMethod,
    Permission.CreateShippingMethod,
    Permission.ReadShippingMethod,
    Permission.UpdateShippingMethod,
    Permission.CreateStockLocation,
    Permission.ReadStockLocation,
    Permission.UpdateStockLocation,
    Permission.CreatePromotion,
    Permission.ReadPromotion,
    Permission.UpdatePromotion,
    Permission.CreatePriceList,
    Permission.ReadPriceList,
    Permission.UpdatePriceList,
    Permission.DeletePriceList,
    Permission.CreateListing,
    Permission.ReadListing,
    Permission.UpdateListing,
    Permission.DeleteListing,
    Permission.ReadCountry,
    Permission.ReadZone,
    Permission.ReadSeller,
];

export async function ensureRole(
    scenario: ScenarioContext,
    input: { code: string; description: string; permissions: Permission[] },
    ctx?: RequestContext,
): Promise<Role> {
    const roleService = scenario.app.get(RoleService);
    const activeCtx = ctx ?? scenario.globalCtx;
    const { items } = await roleService.findAll(activeCtx, {
        filter: { code: { eq: input.code } },
    });
    if (items[0]) {
        return items[0];
    }
    return roleService.create(activeCtx, input);
}

export async function createScopedAdmin(
    scenario: ScenarioContext,
    input: {
        firstName: string;
        lastName: string;
        emailAddress: string;
        password: string;
        roleAssignments: RoleAssignmentInput[];
    },
): Promise<Administrator> {
    const administratorService = scenario.app.get(AdministratorService);
    return administratorService.create(scenario.globalCtx, input);
}

export function storeRoleAssignment(roleId: ID, storeId: ID): RoleAssignmentInput {
    return { roleId, scope: { kind: OwnerKind.STORE, storeId } };
}

export function sellerRoleAssignment(roleId: ID, sellerId: ID): RoleAssignmentInput {
    return { roleId, scope: { kind: OwnerKind.SELLER, sellerId } };
}
