import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.stubGlobal(
            'ResizeObserver',
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        );
        container = document.body.appendChild(document.createElement('div'));
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    });

    it('puts the saved-view tabs in a row that scrolls sideways', () => {
        act(() => {
            root.render(
                <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                    <DataTableViewsTabs />
                </I18nProvider>,
            );
        });

        const tabs = [...container.querySelectorAll('[role="tab"]')];
        expect(tabs.map(tab => tab.textContent)).toEqual(['All', 'Enabled products', 'Laptops']);
        const viewport = tabs[0].closest('[data-slot="scroll-row-viewport"]');
        expect(viewport?.closest('[data-scroll-row]')).toBeInstanceOf(HTMLElement);
        expect(tabs.every(tab => viewport?.contains(tab))).toBe(true);
    });
});
