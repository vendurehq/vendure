import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CustomerAddressSelector } from './customer-address-selector.js';

const query = vi.hoisted(() => vi.fn());
vi.mock('@/vdb/graphql/api.js', () => ({ api: { query } }));
vi.mock('@/vdb/components/shared/customer-address-form.js', () => ({
    CustomerAddressForm: () => <form data-testid="new-address-form" />,
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no CSS.escape, which the design system's popup alignment uses.
globalThis.CSS ??= {} as typeof CSS;
CSS.escape ??= (value: string) => value.replace(/[^\w-]/g, char => `\\${char}`);

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const noAddresses = { customer: { id: '1', addresses: [] } };

let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
let observer: MutationObserver;
// Every added node with the text, even one that is gone after the next commit.
// A check of the settled page alone misses the closing tab panel.
let seen: string[];

function render(customerId: string | undefined) {
    act(() => {
        root.render(
            <QueryClientProvider client={client}>
                <I18nProvider i18n={i18n}>
                    <CustomerAddressSelector
                        customerId={customerId}
                        onSelect={vi.fn()}
                        onSubmitNew={vi.fn()}
                        defaultOpen
                    />
                </I18nProvider>
            </QueryClientProvider>,
        );
    });
}

const selectedTab = () => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 20)));

function record(records: MutationRecord[]) {
    for (const mutation of records) {
        for (const node of Array.from(mutation.addedNodes)) {
            if (node.textContent?.includes('No addresses found')) {
                const panel = (mutation.target as Element).closest?.('[role="tabpanel"]');
                seen.push(panel?.outerHTML.slice(0, 400) ?? node.textContent);
            }
        }
    }
}

describe('CustomerAddressSelector without saved addresses', () => {
    beforeEach(() => {
        seen = [];
        query.mockReset();
        client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        observer = new MutationObserver(record);
        observer.observe(document.body, { childList: true, subtree: true });
    });

    afterEach(() => {
        observer.disconnect();
        act(() => root.unmount());
        container.remove();
        client.clear();
        document.body.innerHTML = '';
    });

    function expectNeverShown() {
        record(observer.takeRecords());
        expect(seen).toEqual([]);
        expect(document.body.textContent).not.toContain('No addresses found');
    }

    it('shows the new address tab without a customer', async () => {
        render(undefined);
        await settle();
        expect(selectedTab()).toContain('New address');
        expectNeverShown();
    });

    it('shows the new address tab for a customer already loaded without addresses', async () => {
        client.setQueryData(['customerAddresses', '1'], noAddresses);
        query.mockResolvedValue(noAddresses);
        render('1');
        await settle();
        expect(selectedTab()).toContain('New address');
        expectNeverShown();
    });

    it('shows the loading state on the existing tab while the request runs', async () => {
        query.mockReturnValue(new Promise(() => {}));
        render('1');
        await settle();
        expect(selectedTab()).toContain('Existing address');
        expect(document.body.textContent).toContain('Loading addresses...');
        expectNeverShown();
    });

    it('switches to the new address tab when the request returns no addresses', async () => {
        let resolve!: (value: unknown) => void;
        query.mockReturnValue(new Promise(r => (resolve = r)));
        render('1');
        await settle();
        resolve(noAddresses);
        await settle();
        expect(selectedTab()).toContain('New address');
        expectNeverShown();
    });

    it('switches to the new address tab when the request fails', async () => {
        let reject!: (reason: unknown) => void;
        query.mockReturnValue(new Promise((_, r) => (reject = r)));
        render('1');
        await settle();
        reject(new Error('request failed'));
        await settle();
        expect(selectedTab()).toContain('New address');
        expectNeverShown();
    });
});

describe('CustomerAddressSelector trigger', () => {
    beforeEach(() => {
        query.mockReset();
        client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        client.clear();
        document.body.innerHTML = '';
        vi.restoreAllMocks();
    });

    // OSS-1790 — the trigger is the button itself, with no wrapper around it
    it('renders the trigger as a single native button without a warning', () => {
        const warn = vi.spyOn(console, 'warn');
        const error = vi.spyOn(console, 'error');
        query.mockReturnValue(new Promise(() => {}));
        act(() => {
            root.render(
                <QueryClientProvider client={client}>
                    <I18nProvider i18n={i18n}>
                        <CustomerAddressSelector customerId="1" onSelect={vi.fn()} onSubmitNew={vi.fn()} />
                    </I18nProvider>
                </QueryClientProvider>,
            );
        });
        const trigger = container.querySelector('[aria-haspopup]');
        expect(trigger?.tagName).toBe('BUTTON');
        expect(trigger?.textContent).toContain('Select address');
        expect(trigger?.querySelector('button')).toBeNull();
        expect(container.querySelectorAll('button')).toHaveLength(1);
        expect([...warn.mock.calls, ...error.mock.calls]).toEqual([]);
    });
});
