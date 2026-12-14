import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { DataTableRowLink } from '@vendure-io/ui/components/molecules/data-table/data-table';
import { PlusIcon } from 'lucide-react';

import { useCanCreateInStore } from '../../../../common/settings-store/settings-store.js';
import { useStoreMarkets } from '../hooks/use-store-settings-lists.js';

/**
 * The Markets of a Store, each linking to its page.
 */
export function StoreMarketsTable({ storeId }: Readonly<{ storeId: string }>) {
    const canCreate = useCanCreateInStore(storeId);
    const { data } = useStoreMarkets(storeId);
    return (
        <div className="flex flex-col gap-2" data-testid="store-markets">
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>
                            <Trans>Code</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Currency</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Prices include tax</Trans>
                        </TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {data?.items.map(market => (
                        <TableRow key={market.id} className="group/row">
                            <TableCell>
                                <DataTableRowLink
                                    render={
                                        <Link to="/markets/$id" params={{ id: market.id }} preload={false} />
                                    }
                                >
                                    {market.code}
                                </DataTableRowLink>{' '}
                                {market.isDefault ? (
                                    <Badge variant="outline">
                                        <Trans>Default</Trans>
                                    </Badge>
                                ) : null}
                            </TableCell>
                            <TableCell>{market.currencyCode}</TableCell>
                            <TableCell>
                                {market.pricesIncludeTax ? <Trans>Yes</Trans> : <Trans>No</Trans>}
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
            {canCreate && (
                <PermissionGuard requires={['CreateSettings', 'CreateMarket']}>
                    <Button
                        variant="outline"
                        size="sm"
                        className="w-fit"
                        render={<Link to="/markets/$id" params={{ id: 'new' }} search={{ storeId }} />}
                    >
                        <PlusIcon />
                        <Trans>Add market</Trans>
                    </Button>
                </PermissionGuard>
            )}
        </div>
    );
}
