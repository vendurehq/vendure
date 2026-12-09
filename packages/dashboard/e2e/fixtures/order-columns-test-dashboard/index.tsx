import { defineDashboardExtension, useLingui } from '@vendure/dashboard';

// #5768 - exercise registration on the real order details table.
defineDashboardExtension({
    dataTables: [
        {
            pageId: 'order-detail',
            blockId: 'order-table',
            additionalColumns: {
                variantReference: {
                    header: () => {
                        const { i18n } = useLingui();
                        return i18n._('Variant reference');
                    },
                    cell: ({ row }) => {
                        const { i18n } = useLingui();
                        return `${i18n._('Reference:')} ${row.original.productVariant?.sku}`;
                    },
                },
            },
        },
    ],
});
