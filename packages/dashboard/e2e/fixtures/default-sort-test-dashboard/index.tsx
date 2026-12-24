import { defineDashboardExtension } from '@vendure/dashboard';

// #5785 - expose a default sort for a built-in list page via the extension API.
defineDashboardExtension({
    dataTables: [
        {
            pageId: 'customer-list',
            viewOptionDefaults: {
                defaultSort: [{ id: 'createdAt', desc: true }],
            },
        },
    ],
});
