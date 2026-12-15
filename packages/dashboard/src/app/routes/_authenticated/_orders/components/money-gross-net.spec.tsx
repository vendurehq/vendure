import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { getByRole } from '@testing-library/dom';
import { FormatProvider } from '@vendure-io/ui/components/molecules/format-provider';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { MoneyGrossNet } from './money-gross-net.js';

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

function renderPrice(priceWithTax: number, price: number) {
    const table = document.createElement('table');
    table.insertRow().insertCell().innerHTML = renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
            <FormatProvider locale="en-US">
                <MoneyGrossNet priceWithTax={priceWithTax} price={price} currencyCode="USD" />
            </FormatProvider>
        </I18nProvider>,
    );
    return table;
}

describe('MoneyGrossNet', () => {
    it.each([
        { priceWithTax: 11999, price: 9999, gross: '$119.99', net: '$99.99' },
        { priceWithTax: 23998, price: 19998, gross: '$239.98', net: '$199.98' },
        { priceWithTax: -1200, price: -1000, gross: '-$12.00', net: '-$10.00' },
    ])('shows and names the tax basis for $gross and $net', ({ priceWithTax, price, gross, net }) => {
        const table = renderPrice(priceWithTax, price);
        const cell = getByRole(table, 'cell', { name: `Inc. Tax ${gross} Ex. Tax ${net}` });

        expect(cell.textContent).toContain(`Inc. Tax ${gross}`);
        expect(cell.textContent).toContain(`Ex. Tax ${net}`);
    });

    it.each([
        { description: 'an untaxed item', value: 9999, amount: '$99.99' },
        { description: 'free shipping', value: 0, amount: '$0.00' },
    ])('shows the amount once for $description', ({ value, amount }) => {
        const table = renderPrice(value, value);

        expect(getByRole(table, 'cell', { name: amount }).textContent).toBe(amount);
    });
});
