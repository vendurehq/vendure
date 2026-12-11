import { Type } from '@vendure/common/lib/shared-types';

import { Asset } from '../../../entity/asset/asset.entity';
import { FacetValue } from '../../../entity/facet-value/facet-value.entity';
import { Facet } from '../../../entity/facet/facet.entity';
import { ProductOptionGroup } from '../../../entity/product-option-group/product-option-group.entity';
import { ProductOption } from '../../../entity/product-option/product-option.entity';

let readByOwner: Set<Type<any>> | undefined;

/**
 * Whether every context reads the catalog entity by owner (see `isReadableOwned()`), whatever
 * Channels it is assigned to: an Asset, Facet, FacetValue, ProductOptionGroup or ProductOption. A
 * ProductOption is read by the owner of its group. The Channel rows of these entities only hold
 * their Store-scoped custom field values.
 *
 * @internal
 */
export function isCatalogEntityReadByOwner(entity: Type<any> | Function): boolean {
    // Built on first use, as the entity classes are not all loaded when this module is
    readByOwner ??= new Set<Type<any>>([Asset, Facet, FacetValue, ProductOptionGroup, ProductOption]);
    return readByOwner.has(entity as Type<any>);
}
