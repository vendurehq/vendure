import { Button } from '@/vdb/components/ui/button.js';
import { LoadingState } from '@/vdb/components/ui/state-views.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { Trans } from '@lingui/react/macro';
import { PlusIcon } from 'lucide-react';

import { isStoreSettingsScope } from '../../../../common/market-setup/use-store-settings-lists.js';
import type { OnlyMarket } from '../hooks/use-store-setup.js';

import { MarketLink } from './market-link.js';

const MAX_COUNTRIES = 3;

/** The countries of a Market, such as "Germany, Austria", with a number for those after the third. */
function getCountryNames(countries: OnlyMarket['countries']): string {
    const names = countries
        .slice(0, MAX_COUNTRIES)
        .map(({ name }) => name)
        .join(', ');
    const rest = countries.length - MAX_COUNTRIES;
    return rest > 0 ? `${names} +${rest}` : names;
}

/**
 * Where a Store with one Market sells, in one line. The button shows the tables of its Markets and
 * Sales Channels, where another country or storefront is added.
 */
export function StoreSellingIn({
    storeId,
    market,
    onShowTables,
}: Readonly<{ storeId: string; market: OnlyMarket | undefined; onShowTables: () => void }>) {
    const { scope } = useScope();
    const { hasPermissions } = usePermissions();
    if (!market) {
        return <LoadingState rows={1} />;
    }
    // As the tables, which stay empty in another scope
    const inScope = isStoreSettingsScope(scope, storeId);
    const canReadMarkets = inScope && hasPermissions(['ReadSettings', 'ReadMarket']);
    const canReadSalesChannels = inScope && hasPermissions(['ReadSettings', 'ReadSalesChannel']);
    const canCreate =
        hasPermissions(['CreateSettings', 'CreateMarket']) ||
        hasPermissions(['CreateSettings', 'CreateSalesChannel']);
    const link = { storeId, marketId: market.id, canOpen: canReadMarkets };
    const { countries, currencyCode } = market;
    const countryNames = getCountryNames(countries);

    return (
        <div
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm"
            data-testid="store-selling-in"
        >
            <p>
                {countries.length ? (
                    <Trans>
                        Selling in{' '}
                        <MarketLink {...link}>
                            {countryNames} ({currencyCode})
                        </MarketLink>
                    </Trans>
                ) : (
                    <Trans>
                        Selling in <MarketLink {...link}>all countries ({currencyCode})</MarketLink>
                    </Trans>
                )}
            </p>
            {(canReadMarkets || canReadSalesChannels) && (
                <Button type="button" variant="outline" size="sm" onClick={onShowTables}>
                    {canCreate ? (
                        <>
                            <PlusIcon />
                            <Trans>Add country / storefront</Trans>
                        </>
                    ) : (
                        <Trans>Show Markets and Sales Channels</Trans>
                    )}
                </Button>
            )}
        </div>
    );
}
