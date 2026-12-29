import { describe, expect, it, vi } from 'vitest';

import { expectInOneScrollRow, setupSpecRoot } from '../../../testing/scroll-row.js';

import { DataTableViewsTabs } from './data-table-views-tabs.js';

const view = (id: string, name: string) => ({
    id,
    name,
    scope: 'user',
    filters: [{ id: 'enabled', value: true }],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
});

vi.mock('../../hooks/use-saved-views.js', () => ({
    useSavedViews: () => ({
        userViews: [view('v1', 'Enabled products'), view('v2', 'Laptops')],
        globalViews: [],
        savedViewsAreAvailable: true,
        canManageGlobalViews: false,
        updateView: vi.fn(),
    }),
}));

vi.mock('@/vdb/hooks/use-data-table-context.js', () => ({
    useDataTableContext: () => ({
        columnFilters: [],
        searchTerm: '',
        handleApplyView: vi.fn(),
        pageId: 'product-list',
        appliedViewId: undefined,
        setAppliedViewId: vi.fn(),
    }),
}));

vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => ({ settings: {} }),
}));

vi.mock('./global-views-sheet.js', () => ({ GlobalViewsSheet: () => null }));
vi.mock('./user-views-sheet.js', () => ({ UserViewsSheet: () => null }));
vi.mock('./save-view-dialog.js', () => ({ SaveViewDialog: () => null }));

describe('DataTableViewsTabs', () => {
    const spec = setupSpecRoot();

    it('puts the saved-view tabs in a row that scrolls sideways', () => {
        spec.render(<DataTableViewsTabs />);

        const tabs = [...spec.container().querySelectorAll('[role="tab"]')];
        expect(tabs.map(tab => tab.textContent)).toEqual(['All', 'Enabled products', 'Laptops']);
        expectInOneScrollRow(tabs);
    });
});
