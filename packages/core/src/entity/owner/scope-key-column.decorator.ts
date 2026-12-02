import { Column } from 'typeorm';

/**
 * The length of a scope key column. A key holds up to a few ids, each at most a 36-character
 * UUID, plus separators.
 */
const SCOPE_KEY_LENGTH = 255;

export interface ScopeKeyColumnConfig {
    /** The class the decorator was applied to */
    target: object;
    propertyName: string;
    /** The property names of the columns the key is made from */
    sourceProperties: string[];
}

const scopeKeyColumns: ScopeKeyColumnConfig[] = [];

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
 *     \@EntityId({ nullable: true }) sellerId: ID | null;
 *
 *     \@ScopeKeyColumn(['sellerId'])
 *     readonly sellerScopeKey: string;
 * }
 * ```
 *
 * The database computes the value (a stored generated column), so it is also correct for rows
 * written with raw SQL. Vendure never writes it, and it is only up to date on an entity which
 * was loaded from the database.
 *
 * @docsCategory entities
 * @docsPage Owned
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
            asExpression: `'${sourceProperties.join(':')}'`,
            insert: false,
            update: false,
        })(target, propertyName);
        scopeKeyColumns.push({ target: target.constructor, propertyName, sourceProperties });
    };
}

export function getScopeKeyColumns(): readonly ScopeKeyColumnConfig[] {
    return scopeKeyColumns;
}
