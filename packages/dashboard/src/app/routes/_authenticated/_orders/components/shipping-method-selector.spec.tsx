import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ShippingMethodSelector } from './shipping-method-selector.js';

vi.mock('@/vdb/components/data-display/money.js', () => ({
    Money: ({ value }: { value: number }) => <span>{value}</span>,
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no PointerEvent; Base UI dispatches one when a radio is clicked.
if (!(window as any).PointerEvent) {
    (window as any).PointerEvent = class extends MouseEvent {};
}

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

const standard = {
    id: '1',
    code: 'standard',
    name: 'Standard Shipping',
    description: '',
    priceWithTax: 500,
    options: [{ code: null, name: null, priceWithTax: 500 }],
};
const courier = {
    id: '2',
    code: 'courier',
    name: 'Courier',
    description: '',
    priceWithTax: 900,
    options: [
        { code: 'morning', name: 'Morning', priceWithTax: 900 },
        { code: 'evening', name: 'Evening', priceWithTax: 1200 },
    ],
};

let container: HTMLDivElement;
let root: Root;

function render(
    props: Partial<Omit<React.ComponentProps<typeof ShippingMethodSelector>, 'onSelect' | 'currencyCode'>>,
) {
    const onSelect = vi.fn();
    act(() => {
        root.render(
            <I18nProvider i18n={i18n}>
                <ShippingMethodSelector
                    eligibleShippingMethods={[standard, courier] as any}
                    currencyCode="USD"
                    onSelect={onSelect}
                    {...props}
                />
            </I18nProvider>,
        );
    });
    return onSelect;
}

// The radio next to the label that names it (a method or an option)
function radio(name: string) {
    const label = Array.from(container.querySelectorAll('label')).find(l => l.textContent?.includes(name));
    let node = label?.parentElement;
    while (node && !node.querySelector('[role="radio"]')) node = node.parentElement;
    return node?.querySelector('[role="radio"]') as HTMLElement;
}

describe('ShippingMethodSelector', () => {
    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });

    it('renders the methods as one radio group with a radio per method', () => {
        render({});
        const group = container.querySelector('[role="radiogroup"][aria-label="Shipping method"]');
        expect(group).not.toBeNull();
        expect(radio('Standard Shipping').getAttribute('role')).toBe('radio');
        expect(radio('Courier').getAttribute('role')).toBe('radio');
    });

    it('selects a method once when its radio is clicked', () => {
        const onSelect = render({});
        act(() => radio('Standard Shipping').click());
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect).toHaveBeenCalledWith({ shippingMethodId: '1' });
    });

    it('selects a method when a free part of its card is clicked', () => {
        const onSelect = render({});
        const card = radio('Standard Shipping').closest('[data-slot="shipping-method-card"]') as HTMLElement;
        act(() => card.click());
        expect(onSelect).toHaveBeenCalledWith({ shippingMethodId: '1' });
    });

    // Clicking the card of the selected method with options must not reset the option
    it('keeps the chosen option when the card of the selected method is clicked', () => {
        const onSelect = render({ selectedShippingMethodId: '2', selectedShippingOptionCode: 'evening' });
        const card = radio('Courier').closest('[data-slot="shipping-method-card"]') as HTMLElement;
        act(() => card.click());
        expect(onSelect).not.toHaveBeenCalled();
    });

    // jsdom does not hand a radio's key events to React parents, so the key goes to the card
    it('selects a method when Enter is pressed in its card', () => {
        const onSelect = render({});
        const card = radio('Courier').closest('[data-slot="shipping-method-card"]') as HTMLElement;
        act(() => {
            card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        expect(onSelect).toHaveBeenCalledWith({ shippingMethodId: '2' });
    });

    it('chooses an option of a method without also selecting the method', () => {
        const onSelect = render({ selectedShippingMethodId: '2', selectedShippingOptionCode: 'morning' });
        act(() => radio('Evening').click());
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect).toHaveBeenCalledWith({ shippingMethodId: '2', shippingOptionCode: 'evening' });
    });
});

// OSS-1735 — the empty text shows only after the request returned no methods
describe('ShippingMethodSelector request states', () => {
    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });

    it('shows method card skeletons, not the empty text, while the request runs', () => {
        render({ eligibleShippingMethods: [], isLoading: true });
        expect(container.querySelector('[data-slot="loading-state"]')).not.toBeNull();
        expect(container.querySelectorAll('[data-skeleton="shipping-method-card"]')).toHaveLength(2);
        expect(container.textContent).not.toContain('No shipping methods available');
    });

    it('shows the empty text when the request returned no methods', () => {
        render({ eligibleShippingMethods: [], isLoading: false });
        expect(container.querySelector('[data-slot="loading-state"]')).toBeNull();
        expect(container.textContent).toContain('No shipping methods available');
    });

    it('shows the methods when the request returned some', () => {
        render({ isLoading: false });
        expect(container.querySelector('[data-slot="loading-state"]')).toBeNull();
        expect(container.querySelectorAll('[data-slot="shipping-method-card"]')).toHaveLength(2);
        expect(container.textContent).not.toContain('No shipping methods available');
    });

    it('keeps the methods on screen while they refetch', () => {
        render({ isLoading: true });
        expect(container.querySelector('[data-slot="loading-state"]')).toBeNull();
        expect(container.querySelectorAll('[data-slot="shipping-method-card"]')).toHaveLength(2);
    });

    it('shows an error with a retry when the request failed', () => {
        const onRetry = vi.fn();
        render({ eligibleShippingMethods: [], error: new Error('failed'), onRetry });
        expect(container.querySelector('[role="alert"]')).not.toBeNull();
        expect(container.textContent).not.toContain('No shipping methods available');
        const retry = Array.from(container.querySelectorAll('button')).find(b =>
            b.textContent?.includes('Try again'),
        );
        act(() => retry?.click());
        expect(onRetry).toHaveBeenCalledTimes(1);
    });
});
