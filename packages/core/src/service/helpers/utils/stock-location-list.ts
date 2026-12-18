import { ID } from '@vendure/common/lib/shared-types';

import { idsAreEqual } from '../../../common/utils';

/**
 * Whether a stock location list of a Market or SalesChannel lets the location serve: an empty list
 * narrows nothing.
 *
 * @internal
 */
export function isInStockLocationList(list: ReadonlyArray<{ id: ID }>, id: ID): boolean {
    return !list.length || list.some(location => idsAreEqual(location.id, id));
}
