import { UserSettingsContext } from '@/vdb/providers/user-settings.js';
import { i18n as globalI18n, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { fireEvent } from '@testing-library/dom';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DefaultRelationInput } from './default-relation-input.js';

// The chip of a selected entity is the config's `label`. Render it for the value without the query.
vi.mock('./relation-input.js', () => ({
    SingleRelationInput: ({ config, value, selectorLabel }: any) =>
        value ? (
            config.label(value)
        ) : (
            <div data-testid="empty" data-placeholder={config.placeholder}>
                {selectorLabel}
            </div>
        ),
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
// The counts use `plural` from `@lingui/core/macro`, which reads the global instance
globalI18n.loadAndActivate({ locale: 'en', messages: {} });

let container: HTMLDivElement;
let root: Root;

const userSettings = { settings: { displayLanguage: 'en', displayLocale: 'US' } } as any;

function renderChip(entityType: string, value: unknown, displayLocale = 'US') {
    act(() => {
        root.render(
            <I18nProvider i18n={i18n}>
                <UserSettingsContext.Provider
                    value={{ settings: { displayLanguage: 'en', displayLocale } } as any}
                >
                    <DefaultRelationInput
                        entityType={entityType as any}
                        fieldDef={{ name: 'relation', type: 'relation' } as any}
                        value={value as any}
                        onChange={vi.fn()}
                        onBlur={vi.fn()}
                        name="relation"
                        ref={vi.fn()}
                    />
                </UserSettingsContext.Provider>
            </I18nProvider>,
        );
    });
}

function renderOrderChip(overrides: Record<string, unknown> = {}) {
    renderChip('Order', {
        id: '1',
        code: 'T_1',
        state: 'PaymentSettled',
        totalWithTax: 156380,
        currencyCode: 'USD',
        customer: { firstName: 'Ada', lastName: 'Lovelace' },
        ...overrides,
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

    // OSS-2110
    it('shows the email address of a customer without a name', () => {
        renderOrderChip({ customer: { firstName: '', lastName: '', emailAddress: 'ada@example.com' } });
        expect(subtitle()?.textContent).toBe('ada@example.com • $1,563.80');
        expect(tooltip()?.textContent).toBe('T_1 - ada@example.com ($1,563.80)');
    });

    it('shows the one name part a customer has', () => {
        renderOrderChip({ customer: { firstName: '', lastName: 'Lovelace' } });
        expect(subtitle()?.textContent).toBe('Lovelace • $1,563.80');
    });
});

describe('DefaultRelationInput customer chip', () => {
    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });

    const customer = {
        id: '1',
        emailAddress: 'ada@example.com',
        phoneNumber: '123',
        user: { verified: true },
    };
    const title = () => container.querySelector('[data-testid="chip"] .font-medium > .truncate');

    it('shows the name and the email address', () => {
        renderChip('Customer', { ...customer, firstName: 'Ada', lastName: 'Lovelace' });
        expect(title()?.textContent).toBe('Ada Lovelace');
        expect(subtitle()?.textContent).toBe('ada@example.com • 123');
        expect(tooltip()?.textContent).toBe('Ada Lovelace (ada@example.com)');
    });

    // OSS-2110
    it('shows the email address one time for a customer without a name', () => {
        renderChip('Customer', { ...customer, firstName: null, lastName: null });
        expect(title()?.textContent).toBe('ada@example.com');
        expect(subtitle()?.textContent).toBe('123');
        expect(tooltip()?.textContent).toBe('ada@example.com');
    });
});

// OSS-1843 — the relation picker had an empty search placeholder and English-only labels
describe('DefaultRelationInput texts', () => {
    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });

    it.each([
        ['Product', 'Search products...', 'Select product'],
        ['ProductVariant', 'Search product variants...', 'Select product variant'],
        ['Administrator', 'Search administrators...', 'Select administrator'],
    ])('names the search of %s', (entityType, placeholder, selectorLabel) => {
        renderChip(entityType, null);
        const empty = container.querySelector('[data-testid="empty"]');
        expect(empty?.getAttribute('data-placeholder')).toBe(placeholder);
        expect(empty?.textContent).toBe(selectorLabel);
    });

    it('formats the size of an asset in the display locale', () => {
        const asset = { id: '1', name: 'a.png', mimeType: 'image/png', fileSize: 2_048_000 };
        renderChip('Asset', asset, 'US');
        expect(subtitle()?.textContent).toBe('image/png • 2,000 KB');
        renderChip('Asset', asset, 'DE');
        expect(subtitle()?.textContent).toBe('image/png • 2.000 KB');
    });

    it('formats the dates of a promotion in the display locale', () => {
        const promotion = { id: '1', name: 'Sale', enabled: true, startsAt: '2026-03-14T12:00:00Z' };
        renderChip('Promotion', promotion, 'US');
        expect(subtitle()?.textContent).toBe('Starts: Mar 14, 2026');
        renderChip('Promotion', promotion, 'DE');
        expect(subtitle()?.textContent).toBe('Starts: 14 Mar 2026');
    });

    it('counts in the singular and the plural', () => {
        renderChip('Facet', { id: '1', name: 'Colour', code: 'colour', valueList: { totalItems: 1 } });
        expect(subtitle()?.textContent).toBe('colour • 1 value');
        renderChip('Facet', { id: '1', name: 'Colour', code: 'colour', valueList: { totalItems: 3 } });
        expect(subtitle()?.textContent).toBe('colour • 3 values');
    });

    it('shows a disabled product as a badge', () => {
        renderChip('Product', { id: '1', name: 'Boots', slug: 'boots', enabled: false });
        expect(subtitle()?.textContent).toBe('boots');
        expect(container.querySelector('[data-slot="status-badge"]')?.textContent).toBe('Disabled');
    });
});

describe('DefaultRelationInput for an entity without a selector', () => {
    let warn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        warn.mockRestore();
    });

    it('sets the typed id, and null when the input is emptied', () => {
        const supplierField = { name: 'supplier', type: 'relation', entity: 'Supplier', readonly: false };
        const onChange = vi.fn();
        act(() => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <UserSettingsContext.Provider value={userSettings}>
                        <DefaultRelationInput
                            fieldDef={supplierField as any}
                            value="7"
                            onChange={onChange}
                            onBlur={vi.fn()}
                            name="supplierId"
                            ref={vi.fn()}
                        />
                    </UserSettingsContext.Provider>
                </I18nProvider>,
            );
        });
        const input = container.querySelector('input')!;

        act(() => void fireEvent.change(input, { target: { value: '8' } }));
        expect(onChange).toHaveBeenLastCalledWith('8');
        act(() => void fireEvent.change(input, { target: { value: '' } }));
        expect(onChange).toHaveBeenLastCalledWith(null);
    });
});
