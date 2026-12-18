import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { OwnerLabel } from '@/vdb/components/shared/owner-label.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { DeletePriceListsBulkAction } from './components/price-list-bulk-actions.js';
import { priceListListDocument } from './price-lists.graphql.js';

export const Route = createFileRoute('/_authenticated/_price-lists/price-lists')({
    component: PriceListListPage,
    loader: () => ({ breadcrumb: () => <Trans>Price lists</Trans> }),
});

function PriceListListPage() {
    const { t } = useLingui();
    return (
        <ListPage
            pageId="price-list-list"
            title={<Trans>Price lists</Trans>}
            listQuery={priceListListDocument}
            route={Route}
            defaultVisibility={{
                id: false,
                createdAt: false,
                updatedAt: false,
                marketIds: false,
                pricesIncludeTax: false,
                percentageAdjustment: false,
                targets: false,
                validFrom: false,
                validUntil: false,
            }}
            defaultColumnOrder={['name', 'code', 'currencyCode', 'owner', 'priority', 'isBase', 'enabled']}
            customizeColumns={{
                name: {
                    cell: ({ row }) => <DetailPageButton id={row.original.id} label={row.original.name} />,
                },
                owner: {
                    cell: ({ row }) =>
                        row.original.owner ? <OwnerLabel owner={row.original.owner} /> : null,
                },
                isBase: {
                    cell: ({ row }) =>
                        row.original.isBase ? (
                            <Badge variant="outline">
                                <Trans>Base</Trans>
                            </Badge>
                        ) : null,
                },
            }}
            searchPlaceholder={t`Search price lists...`}
            onSearchTermChange={searchTerm => ({ name: { contains: searchTerm } })}
            bulkActions={[{ component: DeletePriceListsBulkAction }]}
        >
            <ActionBarItem itemId="create-button" requiresPermission={['CreatePriceList', 'CreateCatalog']}>
                <Button render={<Link to="./new" />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New price list</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
