import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../ui/dropdown-menu.js';
import { DataTableBulkActionItem } from './data-table-bulk-action-item.js';

vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ hasPermissions: () => true }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// #5853 — confirmation triggers must retain their role inside a menu.
it('exposes a confirmed bulk action as a menu item', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => {
            root.render(
                <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                    <DropdownMenu open>
                        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
                        <DropdownMenuContent>
                            <DataTableBulkActionItem
                                label="Archive"
                                confirmationText="Archive selected items?"
                                onClick={vi.fn()}
                            />
                        </DropdownMenuContent>
                    </DropdownMenu>
                </I18nProvider>,
            );
        });
        const action = document.querySelector('[data-slot="alert-dialog-trigger"]');
        expect(action?.textContent).toBe('Archive');
        expect(action?.getAttribute('role')).toBe('menuitem');
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
