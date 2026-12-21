import { Type } from '@vendure/common/lib/shared-types';
import { Check } from 'typeorm';

import { getAtMostOneCheckPlaceholder, registerAtMostOneCheck } from '../scoped-entity-registry';

/**
 * @description
 * Adds a check constraint so that at most one of two nullable columns is set, as
 * {@link OwnedColumns} does for the owner columns. For example, a {@link RoleAssignment} is
 * global, in a Store or for a Seller, but never both in a Store and for a Seller:
 *
 * ```ts
 * \@AtMostOneOf(['storeId', 'sellerId'])
 * \@Entity()
 * export class RoleAssignment extends VendureEntity {
 *     \@EntityId({ nullable: true }) storeId: ID | null;
 *     \@EntityId({ nullable: true }) sellerId: ID | null;
 * }
 * ```
 *
 * The check is written for the database once the entity metadata is built. On MySQL and MariaDB,
 * where TypeORM creates no check constraints, Vendure adds it itself, with the same version limits
 * as the owner check.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export function AtMostOneOf(properties: [string, string]) {
    return (target: Type<any>) => {
        const placeholder = getAtMostOneCheckPlaceholder(properties);
        Check(placeholder)(target);
        registerAtMostOneCheck({ target, properties, placeholder });
    };
}
