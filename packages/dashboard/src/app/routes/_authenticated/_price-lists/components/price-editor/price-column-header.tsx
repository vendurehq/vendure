import { Plural, Trans } from '@lingui/react/macro';

import {
    PriceListAudience,
    PriceListStatus,
    PriceListTaxBasis,
} from '../../../../../common/prices/price-list-labels.js';
import type {
    usePriceAudiences,
    VariantPriceList,
} from '../../../../../common/prices/use-variant-price-lists.js';
import { reachLabel, type ColumnReach } from '../../utils/price-editor-cells.js';

/** Where the list applies, in a few words: its Markets, or how many in how many Stores. */
export function PriceListReach({ list, reach }: Readonly<{ list: VariantPriceList; reach: ColumnReach }>) {
    const label = reachLabel(list, reach);
    switch (label.kind) {
        case 'every': {
            const { currencyCode } = label;
            return <Trans>Every {currencyCode} Market</Trans>;
        }
        case 'markets':
            return label.codes.join(' + ');
        case 'count': {
            const { markets, stores } = label;
            return stores > 1 ? (
                <Trans>
                    <Plural value={markets} one="# Market" other="# Markets" /> in{' '}
                    <Plural value={stores} one="# Store" other="# Stores" />
                </Trans>
            ) : (
                <Plural value={markets} one="# Market" other="# Markets" />
            );
        }
        case 'none':
            return <Trans>No matching Markets</Trans>;
        case 'unknown':
            return <Trans>Market coverage unknown</Trans>;
    }
}

/**
 * The header of a list's column: where it applies, its name with its status, and its currency,
 * audience and tax basis. A list whose reach is cut by the Stores the editor read says so.
 */
export function PriceColumnHeader({
    list,
    reach,
    audiences,
}: Readonly<{
    list: VariantPriceList;
    reach: ColumnReach;
    audiences: ReturnType<typeof usePriceAudiences>;
}>) {
    const partial = !reach.complete && reach.markets.length > 0;
    return (
        <div className="flex min-w-0 flex-col gap-0.5 text-xs font-normal text-muted-foreground">
            <span className="font-medium text-foreground">
                <PriceListReach list={list} reach={reach} />
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-sm text-foreground-secondary">
                <span className="truncate">{list.name}</span>
                <PriceListStatus list={list} appearance="icon" />
            </span>
            <span>
                {list.currencyCode} · <PriceListAudience list={list} audiences={audiences} /> ·{' '}
                <PriceListTaxBasis list={list} reach={reach} />
            </span>
            {partial && (
                <span>
                    <Trans>Reach not fully loaded</Trans>
                </span>
            )}
        </div>
    );
}
