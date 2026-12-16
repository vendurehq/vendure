import type {
    BuyerPricePreviewMarketPriceInput,
    CreatePriceListEntryInput,
} from '@vendure/common/lib/generated-types';
import type { ID } from '@vendure/common/lib/shared-types';

import { RequestContext, RequestContextScope } from '../../../api/common/request-context';
import type { PriceList } from '../../../entity/price-list/price-list.entity';
import type { Zone } from '../../../entity/zone/zone.entity';

/** @internal */
export interface EntryChange {
    priceListId: ID;
    productVariantId: ID;
    minQuantity: number;
    entry?: CreatePriceListEntryInput;
}

interface PreviewInput {
    now: Date;
    sellerId?: ID | null;
    listings: Map<string, ID>;
    destinationCountryCode?: string | null;
    changes: Array<EntryChange & { list: PriceList }>;
    marketPrices: BuyerPricePreviewMarketPriceInput[];
}

interface ResolvedSource {
    price: number;
    pricesIncludeTax: boolean | null;
    priceListId: ID | null;
    minQuantity: number | null;
}

/** @internal The selected destination cannot be evaluated without a real Order. */
export class PreviewTaxUnavailableError extends Error {}

/**
 * One isolated buyer, offer and destination. The proposed calculation never shares a
 * variant or a request cache with the current calculation. No Order or Session is needed.
 * @internal
 */
export class PricePreviewContext extends RequestContext {
    readonly preview: PreviewInput & {
        sources: Map<string, ResolvedSource>;
        taxes: Map<string, { zone: Zone; countryCode?: string }>;
    };

    constructor(scope: RequestContextScope, input: PreviewInput) {
        super({
            store: scope.store,
            market: scope.market,
            salesChannel: scope.salesChannel,
            apiType: 'shop',
            isAuthorized: false,
            authorizedAsOwnerOnly: false,
        });
        this.preview = { ...input, sources: new Map(), taxes: new Map() };
    }
}
