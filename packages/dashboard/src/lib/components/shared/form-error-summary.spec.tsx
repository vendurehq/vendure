import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { type FieldErrors, useForm } from 'react-hook-form';
import { describe, expect, it } from 'vitest';

import { FormErrorSummary } from './form-error-summary.js';

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

const SKU_ERROR: FieldErrors = { sku: { type: 'required', message: 'SKU is required' } };

function Summary({ errors = SKU_ERROR }: Readonly<{ errors?: FieldErrors }>) {
    const form = useForm({ errors });
    return <FormErrorSummary form={form} />;
}

function renderSummary(errors?: FieldErrors) {
    return renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
            <Summary errors={errors} />
        </I18nProvider>,
    );
}

describe('FormErrorSummary', () => {
    it('lists each field as an in-page link, not a hand-styled button', () => {
        const markup = renderSummary();

        expect(markup).toContain('<a href="#sku">Sku</a>');
        expect(markup).toContain('SKU is required');
        expect(markup).not.toContain('<button');
    });

    it('names a field which picks a record without the "Id", but keeps the name of a custom field', () => {
        const error = { type: 'required', message: 'Required' };
        const markup = renderSummary({
            storeId: error,
            customFields: { erpId: error },
            variants: [{ customFields: { erpId: error } }],
        });
        expect(markup).toContain('<a href="#storeId">Store</a>');
        expect(markup).toContain('<a href="#customFields.erpId">Erp Id</a>');
        expect(markup).toContain('<a href="#variants.0.customFields.erpId">Variants › #1 › Erp Id</a>');
    });
});
