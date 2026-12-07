import {
    AcceptedDifference,
    BehaviourComparison,
    BehaviourDifference,
    BehaviourProbe,
    BehaviourSnapshot,
    StorefrontSnapshot,
} from './types';

const PROBES: BehaviourProbe[] = ['visibleOrders', 'buyerPays', 'orderDestinations', 'storefronts'];

/**
 * @description
 * Compares two snapshots of {@link captureBehaviour}, taken before and after a migration. Objects
 * are compared key by key, and arrays and other values as a whole, so each difference names the
 * deepest key at which the two differ. A probe which only one snapshot has is a difference.
 *
 * A difference which one of `accepted` matches is listed under `accepted` with its name, and not
 * under `differences`.
 *
 * @example
 * ```ts
 * const { differences } = compareBehaviour(before, after, {
 *     accepted: [acceptGlobalWidening(['admin:head-office'])],
 * });
 * expect(differences).toEqual([]);
 * ```
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export function compareBehaviour(
    before: BehaviourSnapshot,
    after: BehaviourSnapshot,
    options: { accepted?: AcceptedDifference[] } = {},
): BehaviourComparison {
    const result: BehaviourComparison = { differences: [], accepted: [] };
    for (const probe of PROBES) {
        const found: BehaviourDifference[] = [];
        diff(before[probe], after[probe], [], (path, b, a) =>
            found.push({ probe, path, before: b, after: a }),
        );
        for (const difference of found) {
            const accepted = options.accepted?.find(a => a.matches(difference, { before, after }));
            if (accepted) {
                result.accepted.push({ ...difference, acceptedAs: accepted.name });
            } else {
                result.differences.push(difference);
            }
        }
    }
    return result;
}

/**
 * @description
 * Accepts that the given actors of the `visibleOrders` probe, such as `'admin:head-office'`, see
 * with each token after the migration what the SuperAdmin sees. That is the `'global'` default of
 * `defaultChannelAssignments`: the role assignments of the default Channel become global ones.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export function acceptGlobalWidening(actors: string[]): AcceptedDifference {
    return {
        name: 'global widening of the default Channel administrators',
        matches: (difference, { after }) => {
            const [actor, token] = difference.path;
            return (
                difference.probe === 'visibleOrders' &&
                difference.path.length === 2 &&
                actors.includes(actor) &&
                stableJson(difference.after) === stableJson(after.visibleOrders?.superadmin?.[token])
            );
        },
    };
}

/**
 * @description
 * Accepts that the products with the given slugs drop out of a storefront, and that its
 * `totalItems` goes down by their number. The count is only accepted when the first page held
 * every product of the storefront (see the `firstPage` option of the plan), as otherwise a
 * product of a later page could have left unseen. The default Store no longer lists the products which
 * the migration gives to another Store, as the v3 default Channel had every product.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export function acceptProductsLeavingStorefront(
    storefront: string,
    slugs: string[],
    name = 'products owned by another Store leave the default Store',
): AcceptedDifference {
    return {
        name,
        matches: (difference, { before, after }) => {
            if (difference.probe !== 'storefronts' || difference.path[0] !== storefront) {
                return false;
            }
            const [, key, slug] = difference.path;
            if (key === 'products' && difference.path.length === 3) {
                return slugs.includes(slug) && difference.after === undefined;
            }
            if (key !== 'totalItems' || difference.path.length !== 2) {
                return false;
            }
            // Only the named products may have left, so that the count is explained by them. That
            // can only be told when the first page held the whole catalog.
            const beforeView = before.storefronts?.[storefront];
            if (!beforeView || Object.keys(beforeView.products).length !== beforeView.totalItems) {
                return false;
            }
            const left = productsLeaving(beforeView, after.storefronts?.[storefront]);
            return (
                left.every(s => slugs.includes(s)) &&
                Number(difference.before) - Number(difference.after) === left.length
            );
        },
    };
}

function productsLeaving(before?: StorefrontSnapshot, after?: StorefrontSnapshot): string[] {
    return Object.keys(before?.products ?? {}).filter(slug => !(slug in (after?.products ?? {})));
}

type OnDifference = (path: string[], before: unknown, after: unknown) => void;

function diff(before: unknown, after: unknown, path: string[], onDifference: OnDifference) {
    if (isRecord(before) && isRecord(after)) {
        const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort((a, b) =>
            a.localeCompare(b),
        );
        for (const key of keys) {
            diff(before[key], after[key], [...path, key], onDifference);
        }
        return;
    }
    if (stableJson(before) !== stableJson(after)) {
        onDifference(path, before, after);
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** JSON with the keys of each object sorted, so that key order makes no difference. */
export function stableJson(value: unknown): string {
    return (
        JSON.stringify(value, (_key, v: unknown) =>
            isRecord(v)
                ? Object.fromEntries(
                      Object.keys(v)
                          .sort((a, b) => a.localeCompare(b))
                          .map(k => [k, v[k]]),
                  )
                : v,
        ) ?? 'undefined'
    );
}
