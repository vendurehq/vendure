import { Type } from '@vendure/common/lib/shared-types';
import { Check, Index, ManyToOne } from 'typeorm';

import { Owned } from '../../common/types/common-types';
import { EntityId } from '../entity-id.decorator';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';

/**
 * The expression the owner check is declared with. It is replaced by an expression with the
 * database's column names and quoting once the entity metadata is built (see
 * `alignOwnerMetadata()`), because TypeORM takes check expressions as raw SQL.
 */
export const OWNER_CHECK_PLACEHOLDER = 'ownerStoreId IS NULL OR ownerSellerId IS NULL';

const ownedEntities = new Set<Type<any>>();

/**
 * @description
 * Adds the owner columns of an {@link Owned} entity: the nullable `ownerStoreId` and
 * `ownerSellerId`, the `ownerSeller` relation, an index on each, and a check constraint so that
 * at most one of them is set. Both null means the entity is owned globally.
 *
 * The entity declares the properties of the {@link Owned} interface without decorators:
 *
 * ```ts
 * \@OwnerColumns()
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
 * check there itself, both on schema synchronization and in generated migrations.
 *
 * @docsCategory entities
 * @docsPage Owned
 * @since 4.0.0
 */
export function OwnerColumns() {
    return (target: Type<Owned>) => {
        const proto = target.prototype;
        ManyToOne(() => Store, { nullable: true })(proto, 'ownerStore');
        Index()(proto, 'ownerStore');
        EntityId({ nullable: true })(proto, 'ownerStoreId');

        ManyToOne(() => Seller, { nullable: true })(proto, 'ownerSeller');
        Index()(proto, 'ownerSeller');
        EntityId({ nullable: true })(proto, 'ownerSellerId');

        Check(OWNER_CHECK_PLACEHOLDER)(target);
        ownedEntities.add(target);
    };
}

/**
 * Returns the entities declared with {@link OwnerColumns}.
 */
export function getOwnedEntities(): ReadonlySet<Type<any>> {
    return ownedEntities;
}
