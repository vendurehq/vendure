import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    countries: [
        { id: '1', code: 'DE', name: 'Germany' },
        { id: '2', code: 'AT', name: 'Austria' },
    ],
}));

vi.mock('@/vdb/hooks/use-available-countries.js', () => ({
    useAvailableCountries: () => ({ data: { countries: { items: mocks.countries } }, isPending: false }),
}));

import { CountrySelect } from './country-select.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

async function renderSelect(element: React.ReactElement) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(
            <QueryClientProvider client={new QueryClient()}>
                <I18nProvider i18n={i18n}>{element}</I18nProvider>
            </QueryClientProvider>,
        );
    });
    return { container, unmount: () => act(() => root.unmount()) };
}

describe('CountrySelect', () => {
    it('shows the country of a code by default', async () => {
        const { container, unmount } = await renderSelect(<CountrySelect value="AT" onChange={vi.fn()} />);
        expect(container.textContent).toContain('Austria (AT)');
        unmount();
    });

    it('shows the country of an id with valueKey="id"', async () => {
        const { container, unmount } = await renderSelect(
            <CountrySelect valueKey="id" value="1" onChange={vi.fn()} />,
        );
        expect(container.textContent).toContain('Germany (DE)');
        unmount();
    });

    it('keeps a saved code of a country that is not enabled selectable when clearable', async () => {
        const { container, unmount } = await renderSelect(
            <CountrySelect clearable value="GB" onChange={vi.fn()} />,
        );
        expect(container.textContent).toContain('GB');
        unmount();
    });

    it('shows nothing selected for a saved id that is not an enabled country', async () => {
        const { container, unmount } = await renderSelect(
            <CountrySelect valueKey="id" value="99" onChange={vi.fn()} />,
        );
        expect(container.textContent).not.toContain('99');
        unmount();
    });

    it('shows "None" for a clearable select without a value', async () => {
        const { container, unmount } = await renderSelect(
            <CountrySelect clearable value={null} onChange={vi.fn()} />,
        );
        expect(container.textContent).toContain('None');
        unmount();
    });
});
