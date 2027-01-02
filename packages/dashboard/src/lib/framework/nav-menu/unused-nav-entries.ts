import type { NavMenuItem, NavMenuSection } from './nav-menu-extensions.js';
import { BUILT_IN_NAV_ITEM_IDS } from './nav-menu-ids.js';

/** The numbers of `scopeSummary`. A 0 can also mean that the administrator may not count the records. */
export interface ShopSummary {
    storeCount: number;
    marketCount: number;
    salesChannelCount: number;
    sellerCount: number;
    priceListCount: number;
}

type HasPermissions = (permissions: string[]) => boolean;

export interface NavPermissions {
    /** In the active scope. */
    hasPermissions: HasPermissions;
    /** Through a global role assignment. */
    hasGlobalPermissions: HasPermissions;
}

interface UnusedEntryRule {
    id: string;
    /** The page of the built-in entry. An extension that puts its own page under the id keeps it. */
    url: string;
    isUnused: (summary: ShopSummary, permissions: NavPermissions) => boolean;
    /** Any of these creates the first record of the page. */
    create?: string[];
    /**
     * The other place that offers to create that record: the administrator needs any permission of each
     * list to get there. Without it the entry stays, because it is the only way.
     */
    offeredElsewhere?: string[][];
}

/** One Store with one Market and one Sales Channel, which the page of the Store shows. */
const hasOneMarket = ({ storeCount, marketCount, salesChannelCount }: ShopSummary) =>
    storeCount === 1 && marketCount === 1 && salesChannelCount === 1;

/**
 * One Store, and no Seller next to the one that every server has. Known only with a global role that
 * may read the Sellers, which also counts every Store.
 */
const hasOneBusiness = ({ storeCount, sellerCount }: ShopSummary, { hasGlobalPermissions }: NavPermissions) =>
    storeCount === 1 && sellerCount === 1 && hasGlobalPermissions(['ReadSeller']);

const STORE_PAGE = [['ReadStore']];
const NEW_STORE_PAGE = [['ReadStore'], ['CreateStore']];

const RULES: UnusedEntryRule[] = [
    {
        id: BUILT_IN_NAV_ITEM_IDS.PriceLists,
        url: '/price-lists',
        // A shop with one Market has one currency
        isUnused: ({ storeCount, marketCount, priceListCount }) =>
            storeCount === 1 && marketCount === 1 && priceListCount === 0,
        create: ['CreatePriceList', 'CreateCatalog'],
        // "Add price" on the page of a variant
        offeredElsewhere: [
            ['ReadProduct', 'ReadCatalog'],
            ['UpdatePriceList', 'UpdateProduct', 'UpdateCatalog'],
        ],
    },
    { id: BUILT_IN_NAV_ITEM_IDS.Listings, url: '/listings', isUnused: hasOneBusiness },
    {
        id: BUILT_IN_NAV_ITEM_IDS.Markets,
        url: '/markets',
        isUnused: hasOneMarket,
        create: ['CreateMarket', 'CreateSettings'],
        offeredElsewhere: STORE_PAGE,
    },
    {
        id: BUILT_IN_NAV_ITEM_IDS.SalesChannels,
        url: '/sales-channels',
        isUnused: hasOneMarket,
        create: ['CreateSalesChannel', 'CreateSettings'],
        offeredElsewhere: STORE_PAGE,
    },
    {
        id: BUILT_IN_NAV_ITEM_IDS.CustomerPools,
        url: '/customer-pools',
        isUnused: hasOneBusiness,
        create: ['CreateCustomerPool'],
        offeredElsewhere: NEW_STORE_PAGE,
    },
    {
        id: BUILT_IN_NAV_ITEM_IDS.Sellers,
        url: '/sellers',
        isUnused: hasOneBusiness,
        create: ['CreateSeller'],
        offeredElsewhere: NEW_STORE_PAGE,
    },
];

/** The built-in entries whose place in the sidebar depends on the size of the shop. */
export const SHOP_SIZE_NAV_ENTRY_IDS: string[] = RULES.map(({ id }) => id);

/**
 * The ids of the built-in entries that the shop has no use for yet. The first Market, price list,
 * Sales Channel, Seller and customer pool can always be created: an entry which is the administrator's
 * only way to do so is not in the list.
 */
export function getUnusedNavEntryIds(summary: ShopSummary, permissions: NavPermissions): string[] {
    const { hasPermissions } = permissions;
    return RULES.filter(({ isUnused, create, offeredElsewhere = [] }) => {
        const canCreate = !!create && hasPermissions(create);
        return isUnused(summary, permissions) && (!canCreate || offeredElsewhere.every(hasPermissions));
    }).map(({ id }) => id);
}

/**
 * The resolved menu without the built-in entries in `unusedIds`. An entry which an extension adds
 * stays, also when it takes the id of a built-in one for a page of its own.
 */
export function withoutUnusedNavEntries(
    menu: Array<NavMenuSection | NavMenuItem>,
    unusedIds: string[],
): Array<NavMenuSection | NavMenuItem> {
    const isUnused = (item: NavMenuItem) =>
        unusedIds.includes(item.id) && RULES.some(({ id, url }) => id === item.id && url === item.url);
    return menu.flatMap(section => {
        const items = 'items' in section ? section.items : undefined;
        if (!items?.some(isUnused)) {
            return [section];
        }
        const used = items.filter(item => !isUnused(item));
        return used.length > 0 ? [{ ...section, items: used }] : [];
    });
}
