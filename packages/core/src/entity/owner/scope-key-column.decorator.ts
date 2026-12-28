import { Column } from 'typeorm';

import { registerScopeKeyColumn, SCOPE_KEY_PLACEHOLDER } from '../scoped-entity-registry';

/**
 * The length of a scope key column. A key holds up to a few ids, each at most a 36-character
 * UUID, plus separators. In utf8mb4 that is at most 1020 bytes, which leaves room for the other
 * columns of a unique index within MySQL's limit of 3072 bytes per index.
 */
const SCOPE_KEY_LENGTH = 255;

/**
 * @description
 * Declares a generated, non-null column which combines nullable key columns into one value, so
 * that a unique index can include them.
 *
 * A unique index treats NULLs as distinct on every supported database, so a unique index over
 * `(variantId, storeId, sellerId)` allows two rows with the same variant and Store and no Seller.
 * Postgres has `NULLS NOT DISTINCT`, but MySQL and MariaDB have no equivalent. A scope key column
 * holds the source columns as text joined with `:`, with an empty string for NULL, and the unique
 * index uses it in place of the nullable columns:
 *
 * ```ts
 * \@Index(['variantId', 'storeId', 'sellerScopeKey'], { unique: true })
 * \@Entity()
 * export class Listing extends VendureEntity {
 *     \@EntityId() variantId: ID;
 *     \@EntityId() storeId: ID;
 *
 *     \@ManyToOne(() => Seller, { nullable: true, onDelete: 'RESTRICT' })
 *     seller: Seller | null;
 *
 *     \@EntityId({ nullable: true }) sellerId: ID | null;
 *
 *     \@ScopeKeyColumn(['sellerId'])
 *     readonly sellerScopeKey: string;
 * }
 * ```
 *
 * A source column which is the join column of a relation must not use `CASCADE`, `SET NULL`
 * or `SET DEFAULT` for `onDelete` or `onUpdate`: MySQL rejects such a foreign key on the base column
 * of a stored generated column. Use the default (`NO ACTION`) or `RESTRICT`. Vendure throws an
 * error on startup otherwise, on every database, so that an entity works on all of them.
 *
 * The key is only unique when no id contains `:` and no id is the empty string, because a NULL is
 * written as an empty string between `:` separators. Vendure's integer and UUID ids meet this. An
 * {@link EntityIdStrategy} with other string ids must too.
 *
 * The database computes the value (a stored generated column), so it is also correct for rows
 * written with raw SQL. Vendure never writes it, and it is only up to date on an entity which
 * was loaded from the database.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export function ScopeKeyColumn(sourceProperties: string[]) {
    return (target: object, propertyName: string) => {
        if (sourceProperties.length === 0) {
            throw new Error(`@ScopeKeyColumn() on "${propertyName}" needs at least one source column`);
        }
        Column({
            type: 'varchar',
            length: SCOPE_KEY_LENGTH,
            nullable: false,
            generatedType: 'STORED',
            // Replaced once the entity metadata is built (see alignOwnerMetadata()), when the
            // database names and quoting of the source columns are known.
            asExpression: SCOPE_KEY_PLACEHOLDER,
            insert: false,
            update: false,
        })(target, propertyName);
        registerScopeKeyColumn({ target: target.constructor, propertyName, sourceProperties });
    };
}
