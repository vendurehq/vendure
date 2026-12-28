import { defineDashboardExtension } from '@vendure/dashboard';
import { Package, User } from 'lucide-react';

interface TestRecord {
    id: string;
    type: string;
    title: string;
    description: string;
    url: string;
}

function toItems(records: TestRecord[]) {
    return records.map(({ type, ...record }) => ({
        ...record,
        icon: type === 'customer' ? User : Package,
    }));
}

// The palette spec answers this URL with `page.route`, so it decides when and how a search ends.
defineDashboardExtension({
    routes: [
        {
            path: '/e2e-extension-page',
            component: () => <h1>E2E extension page</h1>,
            navMenuItem: {
                sectionId: 'system',
                id: 'e2e-extension-page',
                title: 'E2E extension page',
                shortcut: 'x',
            },
        },
    ],
    commandPaletteItems: [
        {
            id: 'e2e-extension-action',
            title: 'E2E extension action',
            onSelect: ({ navigate }) => navigate('/e2e-extension-page'),
        },
    ],
    commandPaletteSources: [
        {
            id: 'e2e-records',
            title: 'Records',
            filter: {
                label: 'Record type',
                options: () => [
                    { value: 'product', label: 'Products' },
                    { value: 'customer', label: 'Customers' },
                ],
            },
            abovePagesWithoutSearch: true,
            search: async ({ search, filter = '', signal }) => {
                if (!search && !filter) {
                    // The recent items, which the palette spec stores
                    const recent = JSON.parse(localStorage.getItem('e2e-command-palette-recent') ?? '[]');
                    return [{ title: 'Recent', items: toItems(recent) }];
                }
                const params = new URLSearchParams({ search, filter });
                const response = await fetch(`/e2e-command-palette?${params}`, { signal });
                if (!response.ok) {
                    throw new Error(`The search failed with status ${response.status}`);
                }
                return [{ items: toItems(await response.json()) }];
            },
        },
    ],
});
