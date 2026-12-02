import { Injectable } from '@nestjs/common';
import { OwnerInput, OwnerKind, Permission } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../../api/common/request-context';
import { ForbiddenError, UserInputError } from '../../../common/error/errors';
import { Owned } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { getChannelScopedCustomFields } from '../../../config/custom-field/custom-field-types';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Store } from '../../../entity/store/store.entity';
import { RoleService } from '../../services/role.service';
import { canEditOwned, getDefaultCreateOwner, OwnerColumnValues } from '../utils/owner-scope';

/**
 * @description
 * Checks who may edit the base data of an {@link Owned} entity, and which owner a new entity gets.
 *
 * The owner of an entity may edit it, and so may a global admin: a user who holds one of the given
 * permissions in the global scope. A global context may edit any entity.
 *
 * A context with no active user is trusted server code, such as a job or a plugin, and is not
 * checked: the API's permission guards check the users.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
@Injectable()
export class OwnerAccessChecker {
    constructor(
        private connection: TransactionalConnection,
        private roleService: RoleService,
        private configService: ConfigService,
    ) {}

    /**
     * @description
     * True if the base data of the entity may be edited in the context.
     */
    async canEdit(ctx: RequestContext, entity: Owned, permissions: Permission[]): Promise<boolean> {
        if (canEditOwned(ctx, entity) || ctx.activeUserId == null) {
            return true;
        }
        return this.isGlobalAdmin(ctx, permissions);
    }

    /**
     * @description
     * Throws a `ForbiddenError` unless the base data of the entity may be edited in the context.
     */
    async assertCanEdit(ctx: RequestContext, entity: Owned, permissions: Permission[]): Promise<void> {
        if (!(await this.canEdit(ctx, entity, permissions))) {
            throw new ForbiddenError();
        }
    }

    /**
     * @description
     * Throws a `ForbiddenError` if an update input changes base data of the entity which may not be
     * edited in the context. Any other context may still set the per-Store values: the fields named
     * in `storeFields`, and the entity's channel-scoped custom fields. Fields which are `undefined`
     * in the input are not changes. The `id` field is ignored.
     */
    async assertCanUpdate(
        ctx: RequestContext,
        entity: Owned,
        entityName: string,
        input: Record<string, any>,
        storeFields: string[],
        permissions: Permission[],
    ): Promise<void> {
        if (!this.changesBaseData(entityName, input, storeFields)) {
            return;
        }
        await this.assertCanEdit(ctx, entity, permissions);
    }

    /**
     * @description
     * The owner columns of an entity created in the context. With no input, the owner comes from
     * the context: global in a global context, and the context's Store otherwise. An owner other
     * than the context's own needs a global admin.
     */
    async resolveCreateOwner(
        ctx: RequestContext,
        input: OwnerInput | null | undefined,
        permissions: Permission[],
    ): Promise<OwnerColumnValues> {
        const defaultOwner = getDefaultCreateOwner(ctx);
        if (!input) {
            return defaultOwner;
        }
        let owner: OwnerColumnValues;
        if (input.kind === OwnerKind.GLOBAL) {
            if (input.storeId != null) {
                throw new UserInputError('error.owner-input-store-id-not-allowed');
            }
            owner = { ownerStoreId: null, ownerSellerId: null };
        } else {
            if (input.storeId == null) {
                throw new UserInputError('error.owner-input-store-id-required');
            }
            await this.connection.getEntityOrThrow(ctx, Store, input.storeId);
            owner = { ownerStoreId: input.storeId, ownerSellerId: null };
        }
        const isDefault =
            owner.ownerStoreId == null
                ? defaultOwner.ownerStoreId == null
                : defaultOwner.ownerStoreId != null &&
                  idsAreEqual(owner.ownerStoreId, defaultOwner.ownerStoreId);
        if (
            !isDefault &&
            !ctx.isGlobal &&
            ctx.activeUserId != null &&
            !(await this.isGlobalAdmin(ctx, permissions))
        ) {
            throw new ForbiddenError();
        }
        return owner;
    }

    private changesBaseData(entityName: string, input: Record<string, any>, storeFields: string[]): boolean {
        const ignored = new Set(['id', 'customFields', ...storeFields]);
        if (Object.entries(input).some(([key, value]) => value !== undefined && !ignored.has(key))) {
            return true;
        }
        const customFields: Record<string, unknown> | undefined = input.customFields;
        if (!customFields) {
            return false;
        }
        // TODO(v4-channels P1-4): the per-Store custom fields are the ones with scope 'store'.
        const storeScoped = new Set(
            getChannelScopedCustomFields(this.configService.customFields, entityName).flatMap(field => [
                field.name,
                `${field.name}Id`,
                `${field.name}Ids`,
            ]),
        );
        return Object.entries(customFields).some(
            ([key, value]) => value !== undefined && !storeScoped.has(key),
        );
    }

    // TODO(v4-channels P4-2): the global scope is the default Channel while Channel exists; read the user's global role assignments instead.
    private async isGlobalAdmin(ctx: RequestContext, permissions: Permission[]): Promise<boolean> {
        const defaultChannelId = await this.roleService.getDefaultChannelId(ctx);
        return this.roleService.userHasAnyPermissionsOnChannel(ctx, defaultChannelId, permissions);
    }
}
