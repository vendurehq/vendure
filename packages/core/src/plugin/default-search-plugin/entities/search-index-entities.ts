import { SearchItemCollection } from './search-item-collection.entity';
import { SearchItemFacet } from './search-item-facet.entity';
import { SearchItem } from './search-item.entity';
import { SearchPrice } from './search-price.entity';

/**
 * The entities of the search index of the DefaultSearchPlugin.
 */
export const searchIndexEntities = [SearchItem, SearchItemFacet, SearchItemCollection, SearchPrice];
