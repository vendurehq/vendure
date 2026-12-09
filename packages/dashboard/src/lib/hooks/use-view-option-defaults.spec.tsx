import { addViewOptionDefaults } from '@/vdb/framework/data-table/data-table-extensions.js';
import { PageBlockContext } from '@/vdb/framework/layout-engine/page-block-provider.js';
import { PageContext } from '@/vdb/framework/layout-engine/page-provider.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { useViewOptionDefaults } from './use-view-option-defaults.js';
const state = vi.hoisted(() => ({ settings: { tableSettings: {} as Record<string, any> } }));
vi.mock('@/vdb/hooks/use-user-settings.js', () => ({ useUserSettings: () => state }));
function read(pageId: string, blockId: string, explicit?: string) {
    let result: any;
    function Harness() {
        result = useViewOptionDefaults<string>(
            { code: true, shared: true, saved: true },
            ['code', 'shared'],
            explicit,
        );
        return null;
    }
    renderToStaticMarkup(
        <PageContext.Provider value={{ pageId }}>
            <PageBlockContext.Provider value={{ blockId, column: 'main' }}>
                <Harness />
            </PageBlockContext.Provider>
        </PageContext.Provider>,
    );
    return result;
}
it('merges visibility per key and orders extension columns before remaining code columns', () => {
    addViewOptionDefaults('defaults-a', 'one', {
        columnVisibility: { shared: false, extension: true },
        columnOrder: ['shared', 'extension'],
    });
    expect(read('defaults-a', 'one')).toEqual({
        defaultColumnVisibility: { code: true, shared: false, saved: true, extension: true },
        defaultColumnOrder: ['shared', 'extension', 'code'],
    });
    state.settings.tableSettings['defaults-a'] = {
        columnVisibility: { saved: false, extension: false },
        columnOrder: [],
    };
    expect(read('defaults-a', 'one')).toEqual({
        defaultColumnVisibility: { code: true, shared: false, saved: false, extension: false },
        defaultColumnOrder: [],
    });
});
it('uses explicit page identity and isolates extension defaults by page and block', () => {
    addViewOptionDefaults('explicit-a', 'one', {
        columnVisibility: { shared: false },
        columnOrder: ['shared'],
    });
    state.settings.tableSettings['explicit-a'] = {
        columnVisibility: { saved: false },
        columnOrder: ['saved'],
    };
    expect(read('context-a', 'one', 'explicit-a')).toEqual({
        defaultColumnVisibility: { code: true, shared: false, saved: false },
        defaultColumnOrder: ['saved'],
    });
    expect(read('context-a', 'one').defaultColumnVisibility).toEqual({
        code: true,
        shared: true,
        saved: true,
    });
    expect(read('explicit-a', 'two').defaultColumnVisibility).toEqual({
        code: true,
        shared: true,
        saved: false,
    });
});
