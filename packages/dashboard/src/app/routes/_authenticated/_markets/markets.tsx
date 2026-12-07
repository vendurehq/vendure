import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Button } from '@/vdb/components/ui/button.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import { ListPage } from '@/vdb/framework/page/list-page.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';

import { DeleteMarketsBulkAction } from './components/market-bulk-actions.js';
import { marketListQuery } from './markets.graphql.js';

export const Route = createFileRoute('/_authenticated/_markets/markets')({
    component: MarketListPage,
    loader: () => ({ breadcrumb: () => <Trans>Markets</Trans> }),
});

// The server lists the Markets of the active Store
function MarketListPage() {
    const { t } = useLingui();
    const { formatLanguageName } = useLocalFormat();
    return (
        <ListPage
            pageId="market-list"
            title={<Trans>Markets</Trans>}
            listQuery={marketListQuery}
            route={Route}
            defaultVisibility={{
                code: true,
                currencyCode: true,
                isDefault: true,
                pricesIncludeTax: true,
                defaultLanguageCode: false,
                availableLanguageCodes: false,
                taxCountryCode: false,
                defaultTaxZone: false,
                defaultShippingZone: false,
                storeId: false,
            }}
            searchPlaceholder={t`Search markets...`}
            onSearchTermChange={searchTerm => ({ code: { contains: searchTerm } })}
            customizeColumns={{
                code: {
                    cell: ({ row }) => <DetailPageButton id={row.original.id} label={row.original.code} />,
                },
                defaultLanguageCode: {
                    cell: ({ row }) => formatLanguageName(row.original.defaultLanguageCode),
                },
                defaultTaxZone: { cell: ({ row }) => row.original.defaultTaxZone?.name },
                defaultShippingZone: { cell: ({ row }) => row.original.defaultShippingZone?.name },
            }}
            bulkActions={[{ component: DeleteMarketsBulkAction }]}
        >
            <ActionBarItem itemId="create-button" requiresPermission={['CreateSettings', 'CreateMarket']}>
                <Button render={<Link to="./new" />}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    <Trans>New Market</Trans>
                </Button>
            </ActionBarItem>
        </ListPage>
    );
}
