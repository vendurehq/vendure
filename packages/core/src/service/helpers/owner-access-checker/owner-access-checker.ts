import { Injectable } from '@nestjs/common';
import { OwnerInput, OwnerKind, Permission } from '@vendure/common/lib/generated-types';
import { Type } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError, ForbiddenError, UserInputError } from '../../../common/error/errors';
import { Owned } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { CustomFields, getStoreScopedCustomFields } from '../../../config/custom-field/custom-field-types';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { VendureEntity } from '../../../entity/base/base.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';
import { RoleService } from '../../services/role.service';
import { canActForSeller, getSellerActingScope } from '../seller-access/seller-access';
import { getDefaultCreateOwner, isReadableOwned, OwnerColumnValues } from '../utils/owner-scope';

/**
 * @description
 * Checks who may edit the base data of an {@link Owned} entity, and which owner a new entity gets.
 *
 * A user may edit an entity owned by the Store of the context, and a global admin, a user who
 * holds one of the given permissions through a global role assignment, may edit any entity. This
 * holds in a global context too: a global entity, or one owned by another Store, needs a global
 * admin there as well. A role assignment in the default Channel's Store, which a request to the
 * default Channel checks its permissions in, does not make a global admin. A Seller context, also
 * of a global admin, may edit and create only the entities of its Seller.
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
        if (ctx.activeUserId == null) {
            return true;
        }
        // A Seller context edits only its Seller's own entities, also for a global admin and in a
        // Store it names
        if (ctx.isSellerContext) {
            return isOwnedByContextSeller(ctx, entity);
        }
        if (isOwnedByContextStore(ctx, entity)) {
            return true;
        }
        return this.isGlobalAdmin(ctx, permissions);
    }

    /**
     * @description
     * As {@link OwnerAccessChecker.canEdit}, but true for an entity without an owner, for entity
     * types which are never global: no owner means a v3 row which has not been migrated yet.
     */
    async canEditOrUnmigrated(
        ctx: RequestContext,
        entity: Owned,
        permissions: Permission[],
    ): Promise<boolean> {
        const unmigrated = entity.ownerStoreId == null && entity.ownerSellerId == null;
        return unmigrated || this.canEdit(ctx, entity, permissions);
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
     * As {@link OwnerAccessChecker.assertCanEdit}, but allows an entity without an owner, as
     * {@link OwnerAccessChecker.canEditOrUnmigrated} does.
     */
    async assertCanEditOrUnmigrated(
        ctx: RequestContext,
        entity: Owned,
        permissions: Permission[],
    ): Promise<void> {
        if (!(await this.canEditOrUnmigrated(ctx, entity, permissions))) {
            throw new ForbiddenError();
        }
    }

    /**
     * @description
     * Returns a loaded entity if the context may read and edit it. Throws an `EntityNotFoundError`
     * if the context can't read it, and a `ForbiddenError` if it may not edit it.
     */
    async getEditableOrThrow<T extends Owned & VendureEntity>(
        ctx: RequestContext,
        entity: T,
        permissions: Permission[],
    ): Promise<T> {
        if (!isReadableOwned(ctx, entity)) {
            throw new EntityNotFoundError(entity.constructor.name, entity.id);
        }
        await this.assertCanEdit(ctx, entity, permissions);
        return entity;
    }

    /**
     * @description
     * Throws a `ForbiddenError` if an update input changes base data which may not be edited in
     * the context. Any other context may still set the per-Store values: the fields named in
     * `storeFields`, and the entity's Store-scoped custom fields.
     *
     * A field is a change only if its value differs from the entity's current value, so a client
     * which sends back every field of the entity, changed or not, is not refused. Fields which are
     * `undefined` in the input are not changes, and the `id` field is ignored.
     */
    async assertCanUpdate(ctx: RequestContext, options: OwnedUpdateCheck): Promise<void> {
        if (!(await this.changesBaseData(ctx, options))) {
            return;
        }
        await this.assertCanEdit(ctx, options.owner, options.permissions);
    }

    /**
     * @description
     * The owner columns of an entity created in the context. With no input, the owner comes from
     * the context: the Seller in a Seller context, which needs an entity type a Seller may own,
     * global in a global context, and the context's Store otherwise. Throws a
     * `ForbiddenError` unless the entity may be created for that owner, see
     * {@link OwnerAccessChecker.canCreateFor}: a global owner, the default in a global context,
     * or another Store needs a global admin, and a Seller owner a context which acts for the Seller.
     *
     * `options.allowedKinds` names the owner kinds of the entity type. An entity type which is never
     * global (see {@link STORE_OR_SELLER_OWNED}) defaults to the context's Store, also in a global
     * context.
     */
    async resolveCreateOwner(
        ctx: RequestContext,
        input: OwnerInput | null | undefined,
        permissions: Permission[],
        options: ResolveCreateOwnerOptions = {},
    ): Promise<OwnerColumnValues> {
        const allowedKinds = options.allowedKinds ?? [OwnerKind.GLOBAL, OwnerKind.STORE];
        if (!input) {
            const defaultOwner: OwnerColumnValues =
                allowedKinds.includes(OwnerKind.GLOBAL) || ctx.isSellerContext
                    ? getDefaultCreateOwner(ctx)
                    : // Throws in a context without a Store: the owner is never guessed
                      { ownerStoreId: ctx.storeId, ownerSellerId: null };
            assertSellerOwnerAllowed(defaultOwner, { allowedKinds });
            return this.assertCanCreateFor(ctx, defaultOwner, permissions);
        }
        if (!allowedKinds.includes(input.kind)) {
            throw new UserInputError(
                input.kind === OwnerKind.GLOBAL
                    ? 'error.owner-input-global-not-allowed'
                    : input.kind === OwnerKind.SELLER
                      ? 'error.owner-input-seller-not-supported'
                      : 'error.owner-input-kind-not-allowed',
                { kind: input.kind },
            );
        }
        if (input.kind !== OwnerKind.SELLER && input.sellerId != null) {
            throw new UserInputError('error.owner-input-seller-id-not-allowed');
        }
        return this.assertCanCreateFor(ctx, await this.getOwnerOfInput(ctx, input), permissions);
    }

    private async assertCanCreateFor(
        ctx: RequestContext,
        owner: OwnerColumnValues,
        permissions: Permission[],
    ): Promise<OwnerColumnValues> {
        if (!(await this.canCreateFor(ctx, owner, permissions))) {
            throw new ForbiddenError();
        }
        return owner;
    }

    private async getOwnerOfInput(ctx: RequestContext, input: OwnerInput): Promise<OwnerColumnValues> {
        let owner: OwnerColumnValues;
        if (input.kind === OwnerKind.SELLER) {
            if (input.sellerId == null) {
                throw new UserInputError('error.owner-input-seller-id-required');
            }
            if (input.storeId != null) {
                throw new UserInputError('error.owner-input-store-id-not-allowed');
            }
            await this.connection.getEntityOrThrow(ctx, Seller, input.sellerId);
            owner = { ownerStoreId: null, ownerSellerId: input.sellerId };
        } else if (input.kind === OwnerKind.GLOBAL) {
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
        return owner;
    }

    /**
     * @description
     * True if an entity with the given owner may be created in the context: the Store of the
     * context, or any owner for a global admin. So in a global context, whose own owner is global
     * (see `resolveCreateOwner()`), a user needs to be a global admin. A Seller owner also needs a
     * context which acts for the Seller, and in a global context a global admin.
     */
    async canCreateFor(
        ctx: RequestContext,
        owner: OwnerColumnValues,
        permissions: Permission[],
    ): Promise<boolean> {
        if (owner.ownerSellerId != null) {
            if (!canActForSeller(ctx, owner.ownerSellerId)) {
                return false;
            }
            if (ctx.activeUserId == null || getSellerActingScope(ctx).kind === 'seller') {
                return true;
            }
            return this.isGlobalAdmin(ctx, permissions);
        }
        if (ctx.activeUserId == null) {
            return true;
        }
        // A Seller context creates only for its Seller
        if (ctx.isSellerContext) {
            return false;
        }
        if (isOwnedByContextStore(ctx, owner)) {
            return true;
        }
        return this.isGlobalAdmin(ctx, permissions);
    }

    private async changesBaseData(ctx: RequestContext, options: OwnedUpdateCheck): Promise<boolean> {
        const { entity, input, storeFields, currentValues = {}, orderedFields = [] } = options;
        const ignored = new Set(['id', 'customFields', 'translations', ...storeFields]);
        for (const [key, value] of Object.entries(input)) {
            if (value === undefined || ignored.has(key)) {
                continue;
            }
            const current = key in currentValues ? currentValues[key] : (entity as any)[key];
            if (!valuesEqual(value, current, orderedFields.includes(key))) {
                return true;
            }
        }
        if (input.translations && this.translationsChange(input.translations, (entity as any).translations)) {
            return true;
        }
        return input.customFields ? this.customFieldsChange(ctx, options) : false;
    }

    private translationsChange(inputTranslations: any[], currentTranslations: any[] | undefined): boolean {
        return inputTranslations.some(translation => {
            const current = currentTranslations?.find(t => t.languageCode === translation.languageCode);
            if (!current) {
                return true;
            }
            return Object.entries(translation).some(([key, value]) => {
                if (value === undefined || key === 'id' || key === 'languageCode') {
                    return false;
                }
                if (key === 'customFields') {
                    return Object.entries((value as Record<string, unknown>) ?? {}).some(
                        ([field, fieldValue]) =>
                            fieldValue !== undefined &&
                            !valuesEqual(fieldValue, current.customFields?.[field], true),
                    );
                }
                return !valuesEqual(value, current[key]);
            });
        });
    }

    private async customFieldsChange(ctx: RequestContext, options: OwnedUpdateCheck): Promise<boolean> {
        const { entity, entityType, input } = options;
        const fieldConfigs = this.configService.customFields[entityType.name as keyof CustomFields] ?? [];
        const storeScoped = new Set(
            getStoreScopedCustomFields(this.configService.customFields, entityType.name).map(f => f.name),
        );
        const relationNames: string[] = [];
        for (const [key, value] of Object.entries(input.customFields as Record<string, unknown>)) {
            if (value === undefined) {
                continue;
            }
            const relationField = fieldConfigs.find(
                f => f.type === 'relation' && (key === `${f.name}Id` || key === `${f.name}Ids`),
            );
            const name = relationField?.name ?? key;
            if (storeScoped.has(name)) {
                continue;
            }
            if (relationField) {
                relationNames.push(name);
                continue;
            }
            // A list custom field keeps its order, so a reordered list is a change
            if (!valuesEqual(value, (entity as any).customFields?.[name], true)) {
                return true;
            }
        }
        if (!relationNames.length) {
            return false;
        }
        const withRelations = await this.connection.getRepository(ctx, entityType).findOne({
            where: { id: entity.id },
            relations: { customFields: Object.fromEntries(relationNames.map(n => [n, true])) },
            loadEagerRelations: false,
        } as any);
        return relationNames.some(name => {
            const current = (withRelations as any)?.customFields?.[name];
            const inputValue = input.customFields[`${name}Id`] ?? input.customFields[`${name}Ids`];
            const currentIds = Array.isArray(current) ? current.map(r => r.id) : (current?.id ?? null);
            return !valuesEqual(inputValue, currentIds);
        });
    }

    /**
     * A global administrator for these permissions holds one of them through a global role
     * assignment. An assignment in a Store, the default Channel's Store included, does not count.
     */
    private isGlobalAdmin(ctx: RequestContext, permissions: Permission[]): Promise<boolean> {
        return this.roleService.userHasAnyPermissionsOn(ctx, 'global', permissions);
    }
}

/**
 * True if the owner is the Seller of a Seller context.
 */
function isOwnedByContextSeller(ctx: RequestContext, owner: OwnerColumnValues): boolean {
    return owner.ownerSellerId != null && idsAreEqual(owner.ownerSellerId, ctx.sellerId);
}

/**
 * True if the owner is the Store of the context. A context checks its permissions in its Store,
 * so a user who passed the API's permission guard may edit what that Store owns. In a global
 * context this is the default Channel's Store, while Channel exists, and not the global owner.
 */
function isOwnedByContextStore(ctx: RequestContext, owner: OwnerColumnValues): boolean {
    const storeId = ctx.store?.id;
    return (
        owner.ownerSellerId == null &&
        owner.ownerStoreId != null &&
        storeId != null &&
        idsAreEqual(owner.ownerStoreId, storeId)
    );
}

/**
 * @description
 * Throws unless the entity type allows the owner's kind, for a Seller owner: a Seller context
 * creates for its Seller, which needs an entity type a Seller may own. A caller which takes the
 * owner from {@link getDefaultCreateOwner} rather than from
 * {@link OwnerAccessChecker}`.resolveCreateOwner()` runs this check itself.
 *
 * @internal
 */
export function assertSellerOwnerAllowed(
    owner: OwnerColumnValues,
    options: ResolveCreateOwnerOptions = {},
): void {
    const allowedKinds = options.allowedKinds ?? [OwnerKind.GLOBAL, OwnerKind.STORE];
    if (owner.ownerSellerId != null && !allowedKinds.includes(OwnerKind.SELLER)) {
        throw new UserInputError('error.owner-input-seller-not-supported', { kind: OwnerKind.SELLER });
    }
}

/**
 * @description
 * The options of {@link OwnerAccessChecker}`.resolveCreateOwner()` for an entity type which a
 * Seller may own as well: Product, ProductOptionGroup, PriceList and Asset.
 *
 * @internal
 */
export const SELLER_OWNABLE: ResolveCreateOwnerOptions = {
    allowedKinds: [OwnerKind.GLOBAL, OwnerKind.STORE, OwnerKind.SELLER],
};

/**
 * @description
 * The owner kinds of an entity type which a Store or a Seller always owns, and which is never
 * global, for {@link OwnerAccessChecker}`.resolveCreateOwner()`: Promotion, ShippingMethod and
 * StockLocation.
 *
 * @internal
 */
export const STORE_OR_SELLER_OWNED: ResolveCreateOwnerOptions = {
    allowedKinds: [OwnerKind.STORE, OwnerKind.SELLER],
};

/**
 * @description
 * The options of {@link OwnerAccessChecker}`.resolveCreateOwner()`.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
export interface ResolveCreateOwnerOptions {
    /**
     * The owner kinds which the entity type allows. Defaults to `GLOBAL` and `STORE`.
     */
    allowedKinds?: OwnerKind[];
}

/**
 * @description
 * The arguments of {@link OwnerAccessChecker}`.assertCanUpdate()`.
 *
 * @docsCategory service-helpers
 * @since 4.0.0
 */
export interface OwnedUpdateCheck {
    /** The entity whose owner decides who may edit, such as the Product of a ProductVariant */
    owner: Owned;
    /** The type of the entity being updated, for its custom field config */
    entityType: Type<VendureEntity>;
    /** The entity being updated, as it is now, with its translations */
    entity: VendureEntity;
    input: Record<string, any>;
    /** The input fields which hold per-Store values */
    storeFields: string[];
    /**
     * The current values of input fields which are not plain columns of the entity, such as
     * `assetIds`, keyed by the input field name
     */
    currentValues?: Record<string, unknown>;
    /** The list fields whose order is part of the data, such as `assetIds` */
    orderedFields?: string[];
    permissions: Permission[];
}

/**
 * Compares an input value with a stored one: ids by their string form, dates by time, and lists as
 * sets unless `ordered`. Null and undefined are equal.
 */
function valuesEqual(a: unknown, b: unknown, ordered = false): boolean {
    if (a == null || b == null) {
        return a == null && b == null;
    }
    if (a instanceof Date || b instanceof Date) {
        return new Date(a as any).getTime() === new Date(b as any).getTime();
    }
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
            return false;
        }
        const left = ordered ? a : [...a].sort(compareLoosely);
        const right = ordered ? b : [...b].sort(compareLoosely);
        return left.every((value, i) => valuesEqual(value, right[i], ordered));
    }
    if (typeof a === 'object' && typeof b === 'object') {
        const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
        return [...keys].every(key => valuesEqual((a as any)[key], (b as any)[key], ordered));
    }
    if (typeof a !== typeof b && (typeof a === 'number' || typeof b === 'number')) {
        return String(a) === String(b);
    }
    return a === b;
}

function compareLoosely(a: unknown, b: unknown): number {
    const left = JSON.stringify(a) ?? '';
    const right = JSON.stringify(b) ?? '';
    return left < right ? -1 : left > right ? 1 : 0;
}
