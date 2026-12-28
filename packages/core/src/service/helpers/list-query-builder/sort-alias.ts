/**
 * The alias under which a sorted expression is selected. It is lower case: TypeORM 0.3 leaves the
 * alias of an order by unquoted on PostgreSQL, which folds a mixed-case name to lower case, so it
 * would not match the select. The index keeps two properties that differ only by case apart.
 *
 * @internal
 */
export function sortAlias(index: number, property: string): string {
    return `lqb__sort_${index}_${property.toLowerCase()}`;
}
