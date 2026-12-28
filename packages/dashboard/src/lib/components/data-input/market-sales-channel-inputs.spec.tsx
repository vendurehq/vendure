import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    scope: { kind: 'GLOBAL' } as { kind: string; storeId?: string },
    local: undefined as undefined | { isCovered: boolean; scope: { kind: string; storeId?: string } },
}));

vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({ scope: mocks.scope }) }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({ useLocalScope: () => mocks.local }));
vi.mock('./relation-input.js', () => ({ MultiRelationInput: () => <div>relation input</div> }));

import { MarketInput, SalesChannelInput } from './market-sales-channel-inputs.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

async function render(element: React.ReactElement) {
    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
        root.render(<I18nProvider i18n={i18n}>{element}</I18nProvider>);
    });
    return container.textContent;
}

const props = { value: [], onChange: vi.fn(), name: 'x', onBlur: vi.fn() } as never;

describe('MarketInput and SalesChannelInput', () => {
    it('list nothing in All Stores, which the server refuses', async () => {
        mocks.scope = { kind: 'GLOBAL' };
        mocks.local = undefined;
        expect(await render(<MarketInput {...props} />)).toContain('Pick a Store');
        expect(await render(<SalesChannelInput {...props} />)).toContain('Pick a Store');
    });

    it("list in the page's Store", async () => {
        mocks.local = { isCovered: true, scope: { kind: 'STORE', storeId: '2' } };
        expect(await render(<MarketInput {...props} />)).toBe('relation input');
        expect(await render(<SalesChannelInput {...props} />)).toBe('relation input');
    });

    it("use the Dashboard's Store when the page's scope is refused", async () => {
        mocks.scope = { kind: 'STORE', storeId: '1' };
        mocks.local = { isCovered: false, scope: { kind: 'GLOBAL' } };
        expect(await render(<MarketInput {...props} />)).toBe('relation input');
    });
});
