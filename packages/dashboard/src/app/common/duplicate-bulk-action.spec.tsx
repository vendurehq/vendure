import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DuplicateBulkAction } from './duplicate-bulk-action.js';

const { toastMock, mutateMock } = vi.hoisted(() => ({
    toastMock: Object.assign(vi.fn(), {
        loading: vi.fn(() => 'progress-toast'),
        success: vi.fn(),
        error: vi.fn(),
        dismiss: vi.fn(),
    }),
    mutateMock: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('@/vdb/graphql/api.js', () => ({ api: { mutate: () => mutateMock } }));
vi.mock('@/vdb/hooks/use-paginated-list.js', () => ({
    usePaginatedList: () => ({ refetchPaginatedList: vi.fn() }),
}));
// The menu item and the dialog are not under test: a button for each starts the flow.
vi.mock('@/vdb/components/data-table/data-table-bulk-action-item.js', () => ({
    DataTableBulkActionItem: ({ label, onClick }: { label: React.ReactNode; onClick: () => void }) => (
        <button data-testid="item" onClick={onClick}>
            {label}
        </button>
    ),
}));
vi.mock('./duplicate-entity-dialog.js', () => ({
    DuplicateEntityDialog: ({ onConfirm }: { onConfirm: (input: unknown) => void }) => (
        <button
            data-testid="confirm"
            onClick={() => onConfirm({ code: 'product-duplicator', arguments: [] })}
        />
    ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

async function duplicate(ids: string[]) {
    const table = { resetRowSelection: vi.fn() };
    await act(async () =>
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <I18nProvider i18n={i18n}>
                    <DuplicateBulkAction
                        entityType="Product"
                        duplicatorCode="product-duplicator"
                        requiredPermissions={[]}
                        entityName="Product"
                        selection={ids.map(id => ({ id, name: `Product ${id}` }))}
                        table={table}
                    />
                </I18nProvider>
            </QueryClientProvider>,
        ),
    );
    await act(async () => container.querySelector<HTMLElement>('[data-testid="confirm"]')!.click());
    return table;
}

describe('DuplicateBulkAction', () => {
    it('shows the progress in one loading toast that the result toast replaces', async () => {
        mutateMock.mockResolvedValue({ duplicateEntity: { newEntityId: 'new' } });
        const table = await duplicate(['1', '2', '3']);

        expect(toastMock.loading.mock.calls).toEqual([
            ['Duplicating... (0/3)'],
            ['Duplicating... (1/3)', { id: 'progress-toast' }],
            ['Duplicating... (2/3)', { id: 'progress-toast' }],
            ['Duplicating... (3/3)', { id: 'progress-toast' }],
        ]);
        expect(toastMock.success).toHaveBeenCalledWith('Successfully duplicated 3 Product', {
            id: 'progress-toast',
        });
        expect(toastMock.dismiss).not.toHaveBeenCalled();
        expect(table.resetRowSelection).toHaveBeenCalled();
        expect(container.querySelector('[data-testid="item"]')?.textContent).toBe('Duplicate');
    });

    it('replaces the progress toast once when some items fail', async () => {
        mutateMock
            .mockResolvedValueOnce({ duplicateEntity: { newEntityId: 'new' } })
            .mockRejectedValueOnce(new Error('Server error'));
        await duplicate(['1', '2']);

        expect(toastMock.success).toHaveBeenCalledWith('Successfully duplicated 1 Product', {
            id: 'progress-toast',
        });
        expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('Server error'), {});
    });

    it('replaces the progress toast with the error toast when every item fails', async () => {
        mutateMock.mockRejectedValue(new Error('Server error'));
        await duplicate(['1']);

        expect(toastMock.success).not.toHaveBeenCalled();
        expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('Server error'), {
            id: 'progress-toast',
        });
    });
});
