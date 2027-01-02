import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PickAStorePrompt } from './pick-a-store-prompt.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const useScope = vi.hoisted(() => vi.fn());
vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope }));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

describe('PickAStorePrompt', () => {
    let container: HTMLDivElement;
    let root: Root;
    const setScope = vi.fn();

    beforeEach(() => {
        setScope.mockReset();
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => act(() => root.unmount()));

    function render(isScopeFixed: boolean) {
        useScope.mockReturnValue({
            stores: {
                items: [
                    { id: '1', code: '__default_channel__' },
                    { id: '2', code: 'store-b' },
                ],
            },
            setScope,
            isScopeFixed,
        });
        act(() =>
            root.render(
                <I18nProvider i18n={i18n}>
                    <PickAStorePrompt variant="page" />
                </I18nProvider>,
            ),
        );
    }

    it('makes the Store picked the scope of the page', () => {
        render(false);
        const buttons = container.querySelectorAll('button');
        expect(Array.from(buttons, button => button.textContent)).toEqual(['Default Store', 'store-b']);
        act(() => buttons[1].click());
        expect(setScope).toHaveBeenCalledWith({ kind: 'STORE', storeId: '2' });
    });

    it('is text only where the scope is fixed', () => {
        render(true);
        expect(container.textContent).toBe('Pick a Store to see prices');
        expect(container.querySelector('button')).toBeNull();
    });
});
