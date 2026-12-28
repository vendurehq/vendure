import { Button } from '@/vdb/components/ui/button.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { DataTableRowLink } from '@vendure-io/ui/components/molecules/data-table/data-table';
import { PlusIcon } from 'lucide-react';

import { AssortmentLabel } from '../../../../common/market-setup/assortment-label.js';
import { channelDefault } from '../../../../common/market-setup/market-setup.js';
import { StorefrontCheck, StoreSettingsList } from '../../../../common/market-setup/store-market-setup.js';
import { useStoreSalesChannels } from '../../../../common/market-setup/use-store-settings-lists.js';

export function StoreSalesChannelsTable({
    storeId,
    defaultMarket,
    variantId,
}: Readonly<{ storeId: string; defaultMarket: { id: string; code: string }; variantId?: string }>) {
    const { hasPermissions } = usePermissions();
    const channels = useStoreSalesChannels(storeId);
    const canCreate = channels.canRead && hasPermissions(['CreateSettings', 'CreateSalesChannel']);

    return (
        <div className="flex flex-col gap-3 text-sm" data-testid="store-sales-channels">
            <StoreSettingsList
                list={channels}
                empty={<Trans>No Sales Channels in this Store</Trans>}
                restricted={
                    <Trans>Ask a Store administrator to check the allowed and default Markets.</Trans>
                }
                failed={<Trans>Could not load Sales Channels</Trans>}
            >
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>
                                <Trans>Channel</Trans>
                            </TableHead>
                            <TableHead>
                                <Trans>Default Market</Trans>
                            </TableHead>
                            <TableHead>
                                <Trans>Allowed Markets</Trans>
                            </TableHead>
                            <TableHead>
                                <Trans>Assortment</Trans>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {channels.items.map(channel => (
                            <TableRow key={channel.id} className="group/row">
                                <TableCell className="whitespace-normal break-words">
                                    <DataTableRowLink
                                        render={
                                            <Link
                                                to="/sales-channels/$id"
                                                params={{ id: channel.id }}
                                                // The sales channel page reads the channel in its Store
                                                search={{ variantId, store: storeId }}
                                                preload={false}
                                            />
                                        }
                                    >
                                        {channel.code}
                                    </DataTableRowLink>
                                    {channel.isDefault && (
                                        <span className="text-muted-foreground">
                                            {' '}
                                            · <Trans>Default</Trans>
                                        </span>
                                    )}
                                </TableCell>
                                <TableCell className="whitespace-normal break-words">
                                    {channelDefault(channel, defaultMarket)?.code ?? (
                                        <Trans>First allowed Market</Trans>
                                    )}
                                </TableCell>
                                <TableCell className="whitespace-normal break-words">
                                    {channel.allowedMarkets.length ? (
                                        channel.allowedMarkets.map(market => market.code).join(', ')
                                    ) : (
                                        <Trans>All Markets</Trans>
                                    )}
                                </TableCell>
                                <TableCell className="whitespace-normal">
                                    <AssortmentLabel assortment={channel.assortment} />
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </StoreSettingsList>
            {channels.canRead && (
                <>
                    <p className="text-foreground-secondary">
                        <Trans>
                            By default, the buyer's country does not select a Market. Without a Market code,
                            Vendure tries the channel default, then the Store default. If neither is allowed,
                            it uses the first allowed Market.
                        </Trans>
                    </p>
                    <div className="flex flex-wrap items-center gap-3">
                        {canCreate && (
                            <Button
                                variant="outline"
                                size="sm"
                                render={
                                    <Link
                                        to="/sales-channels/$id"
                                        params={{ id: 'new' }}
                                        search={{ store: storeId, variantId }}
                                    />
                                }
                            >
                                <PlusIcon />
                                <Trans>Add Sales Channel</Trans>
                            </Button>
                        )}
                        <TextLink render={<Link to="/sales-channels" search={{ store: storeId }} />}>
                            <Trans>All Sales Channels</Trans>
                        </TextLink>
                    </div>
                </>
            )}
            <StorefrontCheck />
        </div>
    );
}
