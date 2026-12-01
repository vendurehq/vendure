import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DefaultRelationInput } from './default-relation-input.js';

// The chip of a selected entity is the config's `label`. Render it for the value without the query.
vi.mock('./relation-input.js', () => ({
    SingleRelationInput: ({ config, value }: any) => config.label(value),
    MultiRelationInput: () => null,
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

let container: HTMLDivElement;
let root: Root;

/** The lucide class of the icon on the state badge of an order's chip. */
function stateIconOf(state: string) {
    const order = {
        id: '1',
        code: 'T_1',
        state,
        totalWithTax: 100,
        currencyCode: 'USD',
        customer: { firstName: 'Ada', lastName: 'Lovelace' },
    };
    act(() => {
        root.render(
            <I18nProvider i18n={i18n}>
                <DefaultRelationInput
                    entityType="Order"
                    fieldDef={{ name: 'order', type: 'relation' } as any}
                    value={order as any}
                    onChange={vi.fn()}
                    onBlur={vi.fn()}
                    name="order"
                    ref={vi.fn()}
                />
            </I18nProvider>,
        );
    });
    return container.querySelector('[data-slot="status-badge"] svg')?.getAttribute('class');
}

describe('DefaultRelationInput order chip', () => {
    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });

    // OSS-1753 — the chip showed the tone's icon, not the icon the order list shows for the state
    it.each([
        ['PaymentAuthorized', 'lucide-clock'],
        ['PaymentSettled', 'lucide-banknote'],
        ['Shipped', 'lucide-truck'],
    ])('shows the own icon of %s', (state, iconClass) => {
        expect(stateIconOf(state)).toContain(iconClass);
    });

    it('shows the icon of the tone for a state without its own icon', () => {
        expect(stateIconOf('Modifying')).toContain('lucide-triangle-alert');
    });
});
