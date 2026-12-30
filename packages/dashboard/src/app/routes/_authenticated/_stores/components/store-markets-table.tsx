import { Button } from '@/vdb/components/ui/button.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { DataTableRowLink } from '@vendure-io/ui/components/molecules/data-table/data-table';
import { PlusIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { allowsMarket } from '../../../../common/market-setup/market-setup.js';
import {
    ReturnToVariant,
    StorePriceCoverage,
    StoreSettingsList,
} from '../../../../common/market-setup/store-market-setup.js';
import {
    useStoreMarkets,
    useStoreSalesChannels,
} from '../../../../common/market-setup/use-store-settings-lists.js';

import { MarketLink } from './market-link.js';

export function StoreMarketsTable({
    storeId,
    defaultMarket,
    variantId,
    dashboardScope,
    takesFocus = false,
}: Readonly<{
    storeId: string;
    defaultMarket: { id: string; code: string; currencyCode: string };
    variantId?: string;
    /** The Dashboard's scope, which the price lists and missing prices pages work in. */
    dashboardScope: DashboardScope | undefined;
    /** The table takes the place of the button which showed it, and so its focus. */
    takesFocus?: boolean;
}>) {
    const { hasPermissions } = usePermissions();
    const markets = useStoreMarkets(storeId);
    const channels = useStoreSalesChannels(storeId);
    const canCreate = markets.canRead && hasPermissions(['CreateSettings', 'CreateMarket']);
    const canUpdate = markets.canRead && hasPermissions(['UpdateSettings', 'UpdateMarket']);
    // The default can be on a page of the list that is not loaded, or in a list that can't be read
    const isDefaultListed = markets.items.some(({ id }) => id === defaultMarket.id);
    const { code: defaultCode, currencyCode: defaultCurrency } = defaultMarket;
    const container = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (takesFocus) {
            container.current?.focus();
        }
    }, [takesFocus]);

    return (
        <div
            ref={container}
            tabIndex={takesFocus ? -1 : undefined}
            className="flex flex-col gap-3 text-sm outline-none"
            data-testid="store-markets"
        >
            <StoreSettingsList
                list={markets}
                empty={<Trans>No Markets in this Store</Trans>}
                restricted={<Trans>Ask a Store administrator to review country coverage and pricing.</Trans>}
                failed={<Trans>Could not load Markets</Trans>}
            >
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>
                                <Trans>Market</Trans>
                            </TableHead>
                            <TableHead>
                                <Trans>Countries</Trans>
                            </TableHead>
                            <TableHead>
                                <Trans>Tax</Trans>
                            </TableHead>
                            <TableHead>
                                <Trans>Sales Channels</Trans>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {markets.items.map(market => {
                            const connected = channels.items.filter(channel =>
                                allowsMarket(channel, market.id),
                            );
                            return (
                                <TableRow key={market.id} className="group/row">
                                    <TableCell className="min-w-36 whitespace-normal break-words">
                                        <DataTableRowLink
                                            render={
                                                <Link
                                                    to="/markets/$id"
                                                    params={{ id: market.id }}
                                                    // The Market page reads the Market in its Store
                                                    search={{ variantId, store: storeId }}
                                                    preload={false}
                                                />
                                            }
                                        >
                                            {market.code}
                                        </DataTableRowLink>{' '}
                                        {market.id === defaultMarket.id && (
                                            <span className="whitespace-nowrap text-muted-foreground">
                                                · <Trans>Default</Trans>
                                            </span>
                                        )}
                                        <div className="text-muted-foreground">{market.currencyCode}</div>
                                    </TableCell>
                                    <TableCell className="whitespace-normal break-words">
                                        {market.countries.length ? (
                                            market.countries.map(country => country.name).join(', ')
                                        ) : (
                                            <Trans>All countries</Trans>
                                        )}
                                        {!market.defaultShippingZone && (
                                            <div>
                                                <Trans>No shipping zone</Trans>
                                            </div>
                                        )}
                                    </TableCell>
                                    <TableCell className="whitespace-normal break-words">
                                        <div className="whitespace-nowrap">
                                            {market.pricesIncludeTax ? (
                                                <Trans>Included</Trans>
                                            ) : (
                                                <Trans>Excluded</Trans>
                                            )}
                                            {market.taxCountryCode && ` · ${market.taxCountryCode}`}
                                        </div>
                                        <div className="text-muted-foreground">
                                            {market.defaultTaxZone?.name ?? <Trans>No tax zone</Trans>}
                                        </div>
                                    </TableCell>
                                    <TableCell className="whitespace-normal break-words">
                                        {connected.map(channel => channel.code).join(', ')}
                                        {channels.complete ? (
                                            !connected.length && <Trans>No channel allows this Market</Trans>
                                        ) : (
                                            <div className="text-muted-foreground">
                                                {channels.loading || channels.fetching ? (
                                                    <Trans>Checking…</Trans>
                                                ) : channels.hasMore && !channels.error ? (
                                                    <Trans>More channels to check</Trans>
                                                ) : (
                                                    <Trans>Connections unavailable</Trans>
                                                )}
                                            </div>
                                        )}
                                    </TableCell>
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            </StoreSettingsList>
            {!isDefaultListed && !markets.loading && (
                <p>
                    <Trans>
                        Default Market:{' '}
                        <MarketLink
                            storeId={storeId}
                            marketId={defaultMarket.id}
                            variantId={variantId}
                            canOpen={markets.canRead}
                        >
                            {defaultCode}
                        </MarketLink>{' '}
                        ({defaultCurrency})
                    </Trans>
                </p>
            )}
            {markets.canRead && (
                <>
                    <p className="text-foreground-secondary">
                        {canUpdate ? (
                            <Trans>Open a Market to add countries that share its prices and settings.</Trans>
                        ) : (
                            <Trans>Countries in one Market share its prices and settings.</Trans>
                        )}{' '}
                        {canCreate ? (
                            <Trans>
                                Add a separate Market to set a different local price, even in the same
                                currency.
                            </Trans>
                        ) : (
                            <Trans>
                                Ask a Store administrator to create a separate Market for a different local
                                price.
                            </Trans>
                        )}
                    </p>
                    <div className="flex flex-wrap items-center gap-3">
                        {canCreate && (
                            <Button
                                variant="outline"
                                size="sm"
                                render={
                                    <Link
                                        to="/markets/$id"
                                        params={{ id: 'new' }}
                                        search={{ store: storeId, variantId }}
                                    />
                                }
                            >
                                <PlusIcon />
                                <Trans>Add Market</Trans>
                            </Button>
                        )}
                        <TextLink render={<Link to="/markets" search={{ store: storeId }} />}>
                            <Trans>All Markets</Trans>
                        </TextLink>
                    </div>
                    <StorePriceCoverage storeId={storeId} dashboardScope={dashboardScope} />
                </>
            )}
            <ReturnToVariant variantId={variantId} />
        </div>
    );
}
