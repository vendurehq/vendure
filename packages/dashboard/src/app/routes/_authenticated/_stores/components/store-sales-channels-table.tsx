import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { DataTableRowLink } from '@vendure-io/ui/components/molecules/data-table/data-table';
import { PlusIcon } from 'lucide-react';

import { useCanCreateInStore } from '../../../../common/settings-store/settings-store.js';
import { AssortmentLabel } from '../../_sales-channels/components/assortment-label.js';
import { useStoreSalesChannels } from '../hooks/use-store-settings-lists.js';

/**
 * The SalesChannels of a Store, each linking to its page.
 */
export function StoreSalesChannelsTable({ storeId }: Readonly<{ storeId: string }>) {
    const canCreate = useCanCreateInStore(storeId);
    const { data } = useStoreSalesChannels(storeId);
    return (
        <div className="flex flex-col gap-2" data-testid="store-sales-channels">
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>
                            <Trans>Code</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Token</Trans>
                        </TableHead>
                        <TableHead>
                            <Trans>Assortment</Trans>
                        </TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {data?.items.map(salesChannel => (
                        <TableRow key={salesChannel.id} className="group/row">
                            <TableCell>
                                <DataTableRowLink
                                    render={
                                        <Link
                                            to="/sales-channels/$id"
                                            params={{ id: salesChannel.id }}
                                            preload={false}
                                        />
                                    }
                                >
                                    {salesChannel.code}
                                </DataTableRowLink>{' '}
                                {salesChannel.isDefault ? (
                                    <Badge variant="outline">
                                        <Trans>Default</Trans>
                                    </Badge>
                                ) : null}
                            </TableCell>
                            <TableCell>{salesChannel.token}</TableCell>
                            <TableCell>
                                <AssortmentLabel assortment={salesChannel.assortment} />
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
            {canCreate && (
                <PermissionGuard requires={['CreateSettings', 'CreateSalesChannel']}>
                    <Button
                        variant="outline"
                        size="sm"
                        className="w-fit"
                        render={<Link to="/sales-channels/$id" params={{ id: 'new' }} search={{ storeId }} />}
                    >
                        <PlusIcon />
                        <Trans>Add sales channel</Trans>
                    </Button>
                </PermissionGuard>
            )}
        </div>
    );
}
