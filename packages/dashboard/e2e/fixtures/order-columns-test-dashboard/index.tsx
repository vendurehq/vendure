import { defineDashboardExtension } from '@vendure/dashboard';

// #5768 - exercise registration on the real order details table.
defineDashboardExtension({
    dataTables: [
        {
            pageId: 'order-detail',
            blockId: 'order-table',
            additionalColumns: {
                variantReference: {
                    header: 'Variant reference',
                    cell: ({ row }) => `Reference: ${row.original.productVariant?.sku}`,
                },
            },
        },
    ],
});
