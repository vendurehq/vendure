import { MoneyInput } from '@/vdb/components/data-input/money-input.js';
import { CurrencySelector } from '@/vdb/components/shared/currency-selector.js';
import { Field, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { TableCell } from '@/vdb/components/ui/table.js';
import { api } from '@/vdb/graphql/api.js';
import { graphql, VariablesOf } from '@/vdb/graphql/graphql.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { z } from '@/vdb/lib/zod.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Control, Controller } from 'react-hook-form';

import { createProductVariantsDocument } from '../products.graphql.js';
import { GeneratedVariant } from '../utils/variant-combinations.js';

type CreateProductVariantInput = VariablesOf<typeof createProductVariantsDocument>['input'][number];
export type VariantTranslationLanguageCode = NonNullable<
    CreateProductVariantInput['translations']
>[number]['languageCode'];

export function resolveVariantLanguageCode(input: {
    marketLanguageCode?: VariantTranslationLanguageCode;
    storeLanguageCode?: VariantTranslationLanguageCode;
    contentLanguage?: string;
    availableLanguages?: readonly string[];
}): VariantTranslationLanguageCode {
    const fallback = (input.contentLanguage ||
        input.availableLanguages?.[0] ||
        'en') as VariantTranslationLanguageCode;
    return input.marketLanguageCode ?? input.storeLanguageCode ?? fallback;
}

export function useVariantGenerationDefaults() {
    const { market, store } = useScope();
    const {
        settings: { contentLanguage },
    } = useUserSettings();
    const serverConfig = useServerConfig();
    const defaultLanguageCode = resolveVariantLanguageCode({
        marketLanguageCode: market?.defaultLanguageCode,
        storeLanguageCode: store?.defaultLanguageCode,
        contentLanguage,
        availableLanguages: serverConfig?.availableLanguages,
    });
    const pricing = useVariantPricing();
    return { defaultLanguageCode, currencyCode: pricing.currencyCode, pricing };
}

const variantPriceCurrenciesDocument = graphql(`
    query VariantPriceCurrencies($options: MarketListOptions) {
        markets(options: $options) {
            items {
                id
                currencyCode
            }
        }
    }
`);

/** Placeholder: the currencies of Markets beyond the first 100 can't be picked. */
const MARKET_PAGE_SIZE = 100;

export type VariantPricing = ReturnType<typeof useVariantPricing>;
type PriceCurrencyCode = NonNullable<
    NonNullable<CreateProductVariantInput['prices']>[number]
>['currencyCode'];

/**
 * The currency of the prices which the variant dialogs write, and whether they write stock. A
 * Store scope prices in the currency of its Market, and records stock in its default
 * StockLocation. A scope without a Market, such as the global scope with several Stores, has no
 * currency: the administrator picks one of the currencies of the Markets, and the price is sent
 * with it. That scope has no Store either, so no default StockLocation, and the dialogs send no
 * stock there. With a single Store, the server gives the global scope that Store.
 */
export function useVariantPricing() {
    const { isGlobal, market, store, isLoading: scopeLoading } = useScope();
    const scopeCurrencyCode = market?.currencyCode ?? store?.defaultMarket?.currencyCode;
    const picksCurrency = !scopeCurrencyCode;
    const { data, isPending, error } = useQuery({
        queryKey: ['variantPriceCurrencies'],
        queryFn: () => api.query(variantPriceCurrenciesDocument, { options: { take: MARKET_PAGE_SIZE } }),
        enabled: picksCurrency,
    });
    const currencyCodes = [...new Set(data?.markets.items.map(m => m.currencyCode) ?? [])];
    const [pickedCurrencyCode, setCurrencyCode] = useState<string>();
    const currencyCode: string | undefined = scopeCurrencyCode ?? pickedCurrencyCode ?? currencyCodes.at(0);
    return {
        currencyCode,
        currencyCodes,
        picksCurrency,
        setCurrencyCode,
        /**
         * Whether a variant can be created with a price: not while the scope or the currencies to
         * pick from are loading, nor when they could not be loaded or there are none, as the variant
         * would be created without a price.
         */
        canCreate: !scopeLoading && !(picksCurrency && isPending) && !!currencyCode,
        /** The error of loading the currencies to pick from. */
        error: picksCurrency ? error : null,
        // A global context with several Stores has no Store, so no default StockLocation
        sendsStock: !isGlobal || !!store,
    };
}

/**
 * The price and stock fields of a CreateProductVariantInput: a picked currency is sent with the
 * price, and the stock only where the scope has a default StockLocation.
 */
export function buildVariantPriceAndStock(
    fields: { price: string; stock: string },
    pricing: Pick<VariantPricing, 'currencyCode' | 'picksCurrency' | 'sendsStock'>,
): Pick<CreateProductVariantInput, 'price' | 'prices' | 'stockOnHand'> {
    const price = Number(fields.price);
    const priceInput: Pick<CreateProductVariantInput, 'price' | 'prices'> = !pricing.picksCurrency
        ? { price }
        : pricing.currencyCode
          ? {
                prices: [
                    {
                        currencyCode: pricing.currencyCode as PriceCurrencyCode,
                        price,
                    },
                ],
            }
          : {};
    return pricing.sendsStock ? { ...priceInput, stockOnHand: Number(fields.stock) } : priceInput;
}

/** The currency picker of the variant dialogs, shown in a scope without a Market. */
export function VariantPriceCurrencyPicker({ pricing }: Readonly<{ pricing: VariantPricing }>) {
    if (!pricing.picksCurrency) {
        return null;
    }
    return (
        <Field data-testid="variant-price-currency">
            <FieldLabel>
                <Trans>Currency</Trans>
            </FieldLabel>
            <CurrencySelector
                value={pricing.currencyCode ?? ''}
                onChange={value => pricing.setCurrencyCode(String(value))}
                availableCurrencyCodes={pricing.currencyCodes}
            />
            {pricing.error && <FieldError errors={[{ message: pricing.error.message }]} />}
        </Field>
    );
}

const variantFieldSchema = z
    .object({
        enabled: z.boolean(),
        sku: z.string(),
        price: z.string(),
        stock: z.string(),
    })
    .superRefine((data, ctx) => {
        if (!data.enabled) return;
        if (!data.sku || data.sku.length === 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: 'SKU is required',
                path: ['sku'],
            });
        }
        if (data.price !== '' && (Number.isNaN(Number(data.price)) || Number(data.price) < 0)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: 'Price must be a non-negative number',
                path: ['price'],
            });
        }
        const stockNum = Number(data.stock);
        if (data.stock !== '' && (Number.isNaN(stockNum) || stockNum < 0 || !Number.isInteger(stockNum))) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: 'Stock must be a non-negative integer',
                path: ['stock'],
            });
        }
    });

export const variantGenerationFormSchema = z.object({
    variants: z.record(variantFieldSchema),
});

export type VariantGenerationFormValues = z.infer<typeof variantGenerationFormSchema>;

/**
 * Maps a single generated combination and its filled-in form fields to a
 * CreateProductVariantInput. Shared by the full generation panel and the
 * missing-combinations dialog so both build identical mutation input.
 */
export function buildCreateVariantInput(
    fields: { sku: string; price: string; stock: string },
    combination: Pick<GeneratedVariant, 'optionIds' | 'optionNames'>,
    context: {
        productId: string;
        productName: string;
        languageCode: VariantTranslationLanguageCode;
        pricing: Pick<VariantPricing, 'currencyCode' | 'picksCurrency' | 'sendsStock'>;
    },
): CreateProductVariantInput {
    const name = combination.optionNames.length
        ? `${context.productName} ${combination.optionNames.join(' ')}`
        : context.productName;
    return {
        productId: context.productId,
        sku: fields.sku,
        ...buildVariantPriceAndStock(fields, context.pricing),
        optionIds: combination.optionIds,
        translations: [{ languageCode: context.languageCode, name }],
    };
}

export function formatVariantOptionNames(variant: GeneratedVariant) {
    return variant.optionNames.join(' / ');
}

/**
 * The SKU / Price / Stock table cells for a single generated-variant row, shared by
 * the full generation panel and the missing-combinations dialog so both edit the
 * same react-hook-form fields with identical validation and formatting.
 */
export function VariantGenerationFieldCells({
    control,
    variantId,
    variantName,
    currency,
    stockDisabled,
}: Readonly<{
    control: Control<VariantGenerationFormValues>;
    variantId: string;
    variantName: string;
    currency?: string;
    /** In a scope without a default StockLocation, where no stock is sent */
    stockDisabled?: boolean;
}>) {
    const { t } = useLingui();
    const fieldLabel = (heading: string) => (variantName ? `${heading} (${variantName})` : heading);

    return (
        <>
            <TableCell>
                <Controller
                    control={control}
                    name={`variants.${variantId}.sku`}
                    render={({ field, fieldState }) => (
                        <Field data-invalid={fieldState.invalid || undefined}>
                            <Input
                                {...field}
                                aria-label={fieldLabel(t`SKU`)}
                                placeholder={t`SKU`}
                                data-testid="variant-sku-input"
                            />
                            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                        </Field>
                    )}
                />
            </TableCell>

            <TableCell>
                <Controller
                    control={control}
                    name={`variants.${variantId}.price`}
                    render={({ field, fieldState }) => (
                        <Field data-invalid={fieldState.invalid || undefined}>
                            <MoneyInput
                                {...field}
                                aria-label={fieldLabel(t`Price`)}
                                value={Number(field.value) || 0}
                                onChange={value => field.onChange(value.toString())}
                                currency={currency}
                            />
                            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                        </Field>
                    )}
                />
            </TableCell>

            <TableCell>
                <Controller
                    control={control}
                    name={`variants.${variantId}.stock`}
                    render={({ field, fieldState }) => (
                        <Field data-invalid={fieldState.invalid || undefined}>
                            <Input
                                {...field}
                                aria-label={fieldLabel(t`Stock on Hand`)}
                                type="number"
                                min="0"
                                step="1"
                                disabled={stockDisabled}
                                data-testid="variant-stock-input"
                            />
                            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                        </Field>
                    )}
                />
            </TableCell>
        </>
    );
}
