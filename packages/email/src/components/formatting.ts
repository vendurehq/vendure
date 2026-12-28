/**
 * @description
 * Formats an amount of money, which Vendure stores as an integer in the minor unit of the
 * currency (e.g. cents), e.g. `formatMoney(1234, 'USD', 'en')` => `"$12.34"`. If no currency code
 * is given, the amount is formatted as a plain decimal number.
 *
 * `precision` is the number of decimal places of the stored amounts, from the configured
 * {@link MoneyStrategy}. With a currency code, every decimal place is shown, as the Dashboard
 * does: `formatMoney(9595, 'EUR', 'en', 4)` => `"€0.9595"`. Templates get it from
 * `useEmailContext().moneyPrecision`, and variables from their context.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export function formatMoney(
    amount: number,
    currencyCode?: string | null,
    locale?: string,
    precision = 2,
): string {
    const resolvedLocale = toIntlLocale(locale);
    const value = amount / 10 ** precision;
    if (!currencyCode) {
        return new Intl.NumberFormat(resolvedLocale, {
            style: 'decimal',
            maximumFractionDigits: precision,
        }).format(value);
    }
    return new Intl.NumberFormat(resolvedLocale, {
        style: 'currency',
        currency: currencyCode,
        minimumFractionDigits: precision,
        maximumFractionDigits: precision,
    }).format(value);
}

/**
 * @description
 * Formats a date, given either as a `Date` or as an ISO date string (which is how dates arrive in
 * templates after passing through the job queue).
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export function formatDate(
    value: Date | string,
    locale?: string,
    options?: Intl.DateTimeFormatOptions,
): string {
    const date = typeof value === 'string' ? new Date(value) : value;
    if (Number.isNaN(date.getTime())) {
        return String(value);
    }
    return new Intl.DateTimeFormat(toIntlLocale(locale), options ?? { dateStyle: 'medium' }).format(date);
}

/**
 * @description
 * Appends a `token` query parameter to a URL, e.g. for verification and password reset links.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export function urlWithToken(url: string | undefined | null, token: string | undefined | null): string {
    const base = url ?? '';
    const separator = base.includes('?') ? '&' : '?';
    return `${base}${separator}token=${encodeURIComponent(token ?? '')}`;
}

/**
 * Vendure LanguageCodes use underscores (`pt_BR`), Intl expects BCP 47 tags (`pt-BR`).
 */
function toIntlLocale(locale: string | undefined): string | undefined {
    if (!locale) {
        return undefined;
    }
    const tag = locale.replace(/_/g, '-');
    try {
        return Intl.getCanonicalLocales(tag)[0];
    } catch {
        return undefined;
    }
}
