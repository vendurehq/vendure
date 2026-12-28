import { Button } from '@/vdb/components/ui/button.js';
import { LoadingState } from '@/vdb/components/ui/state-views.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { PlusIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import type { OnlyMarket } from '../hooks/use-store-setup.js';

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
    const { hasPermissions } = usePermissions();
    if (!market) {
        return <LoadingState rows={1} />;
    }
    const canReadMarkets = hasPermissions(['ReadSettings', 'ReadMarket']);
    const canReadSalesChannels = hasPermissions(['ReadSettings', 'ReadSalesChannel']);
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

function MarketLink({
    storeId,
    marketId,
    canOpen,
    children,
}: Readonly<{ storeId: string; marketId: string; canOpen: boolean; children?: ReactNode }>) {
    return canOpen ? (
        <TextLink render={<Link to="/markets/$id" params={{ id: marketId }} search={{ store: storeId }} />}>
            {children}
        </TextLink>
    ) : (
        <strong className="font-medium">{children}</strong>
    );
}
