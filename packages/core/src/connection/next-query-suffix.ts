import { SelectQueryBuilder } from 'typeorm';

/**
 * A number for the parameter and alias names of one condition, so that several conditions can be
 * added to one query. It is the lowest number not yet used by the query, or by the queries it is a
 * subquery of, whose parameters TypeORM shares. A counter would give different SQL text on every
 * call; this gives the same text for the same query.
 *
 * The number is reserved at once through the parameter `reservedParameter(n)`, so that a nested
 * condition built before the caller has set its own parameters gets a different number. Each kind
 * of condition names its reserved parameter differently, so kinds never take numbers from each
 * other.
 */
export function nextQuerySuffix(
    qb: SelectQueryBuilder<any>,
    reservedParameter: (n: number) => string,
    reservedValue: unknown,
): number {
    let root: any = qb;
    while (root.parentQueryBuilder) {
        root = root.parentQueryBuilder;
    }
    const parameters = root.expressionMap.parameters as Record<string, unknown>;
    let n = 0;
    while (reservedParameter(n) in parameters) {
        n++;
    }
    root.setParameter(reservedParameter(n), reservedValue);
    return n;
}
