import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UserSettingsContext } from '@/vdb/providers/user-settings.js';

import { DefaultRelationInput } from './default-relation-input.js';

// The chip of a selected entity is the config's `label`. Render it for the value without the query.
vi.mock('./relation-input.js', () => ({
    SingleRelationInput: ({ config, value }: any) => config.label(value),
    MultiRelationInput: () => null,
}));

// The tooltip content mounts only while it is open. Render it next to the chip.
vi.mock('@/vdb/components/ui/tooltip.js', () => ({
    Tooltip: ({ children }: any) => children,
    TooltipTrigger: ({ children }: any) => <div data-testid="chip">{children}</div>,
    TooltipContent: ({ children }: any) => <div data-testid="tooltip">{children}</div>,
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

let container: HTMLDivElement;
let root: Root;

const userSettings = { settings: { displayLanguage: 'en', displayLocale: 'US' } } as any;

function renderOrderChip(overrides: Record<string, unknown> = {}) {
    const order = {
        id: '1',
        code: 'T_1',
        state: 'PaymentSettled',
        totalWithTax: 156380,
        currencyCode: 'USD',
        customer: { firstName: 'Ada', lastName: 'Lovelace' },
        ...overrides,
    };
    act(() => {
        root.render(
            <I18nProvider i18n={i18n}>
                <UserSettingsContext.Provider value={userSettings}>
                    <DefaultRelationInput
                        entityType="Order"
                        fieldDef={{ name: 'order', type: 'relation' } as any}
                        value={order as any}
                        onChange={vi.fn()}
                        onBlur={vi.fn()}
                        name="order"
                        ref={vi.fn()}
                    />
                </UserSettingsContext.Provider>
            </I18nProvider>,
        );
    });
}

/** The lucide class of the icon on the state badge of an order's chip. */
function stateIconOf(state: string) {
    renderOrderChip({ state });
    return container.querySelector('[data-slot="status-badge"] svg')?.getAttribute('class');
}

const subtitle = () => container.querySelector('[data-testid="chip"] .text-muted-foreground.truncate');
const tooltip = () => container.querySelector('[data-testid="tooltip"]');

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

    // OSS-1800 — a wide code truncated the whole title line, and the state badge with it
    it('truncates the code without the state badge', () => {
        renderOrderChip();
        const badge = container.querySelector('[data-slot="status-badge"]');
        expect(badge?.closest('.truncate')).toBeNull();
        expect(badge?.previousElementSibling?.classList).toContain('truncate');
        expect(badge?.previousElementSibling?.textContent).toBe('T_1');
    });

    // OSS-1800 — the total read "1563.8 USD"
    it('formats the total as money', () => {
        renderOrderChip();
        expect(subtitle()?.textContent).toBe('Ada Lovelace • $1,563.80');
        expect(tooltip()?.textContent).toBe('T_1 - Ada Lovelace ($1,563.80)');
    });

    // OSS-1800 — an order without a customer read "undefined undefined"
    it.each([
        ['no customer', null],
        ['a customer with an empty name', { firstName: '', lastName: '' }],
    ])('leaves out the name and its separator for %s', (_, customer) => {
        renderOrderChip({ customer });
        expect(subtitle()?.textContent).toBe('$1,563.80');
        expect(tooltip()?.textContent).toBe('T_1 ($1,563.80)');
    });

    it('shows the one name part a customer has', () => {
        renderOrderChip({ customer: { firstName: '', lastName: 'Lovelace' } });
        expect(subtitle()?.textContent).toBe('Lovelace • $1,563.80');
    });
});
