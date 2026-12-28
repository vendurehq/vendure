import { Type } from '@vendure/common/lib/shared-types';
import { Check, Index, ManyToOne } from 'typeorm';

import { Owned } from '../../common/types/common-types';
import { EntityId } from '../entity-id.decorator';
import { OWNER_CHECK_PLACEHOLDER, registerScopedEntity } from '../scoped-entity-registry';

/**
 * @description
 * Adds the owner columns of an {@link Owned} entity: the nullable `ownerStoreId` and
 * `ownerSellerId`, the `ownerStore` and `ownerSeller` relations, an index on each, and a check constraint so that
 * at most one of them is set. Both null means the entity is owned globally.
 *
 * The entity declares the properties of the {@link Owned} interface without decorators:
 *
 * ```ts
 * \@OwnedColumns()
 * \@Entity()
 * export class Brand extends VendureEntity implements Owned {
 *     ownerStoreId: ID | null;
 *     ownerStore?: Store | null;
 *     ownerSellerId: ID | null;
 *     ownerSeller?: Seller | null;
 *
 *     \@Column() name: string;
 * }
 * ```
 *
 * The owner relations are not deleted with their owner: deleting a Store or Seller which still owns
 * entities fails. They are deliberately not set to null either, because that would turn the
 * owner's entities into global ones.
 *
 * TypeORM does not create check constraints on MySQL and MariaDB, so Vendure adds the owner
 * check there itself, both on schema synchronization and in generated migrations. MySQL enforces
 * check constraints from 8.0.16 and MariaDB from 10.2.1. On older versions Vendure adds no check
 * and logs a warning, so the database does not stop an entity from having both owners.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export function OwnedColumns() {
    return (target: Type<Owned>) => {
        const proto = target.prototype;
        // The targets are named, not imported: Store and Seller import entities which use this
        // decorator, and the import cycle would run it before this module is initialized.
        ManyToOne('Store', { nullable: true })(proto, 'ownerStore');
        Index()(proto, 'ownerStore');
        EntityId({ nullable: true })(proto, 'ownerStoreId');

        ManyToOne('Seller', { nullable: true })(proto, 'ownerSeller');
        Index()(proto, 'ownerSeller');
        EntityId({ nullable: true })(proto, 'ownerSellerId');

        Check(OWNER_CHECK_PLACEHOLDER)(target);
        registerScopedEntity('owned', target);
    };
}
