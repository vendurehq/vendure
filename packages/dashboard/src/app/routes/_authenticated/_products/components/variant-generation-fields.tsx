import { MoneyInput, type MoneyInputProps } from '@/vdb/components/data-input/money-input.js';
import { MultiSelect } from '@/vdb/components/shared/multi-select.js';
import { Field, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { TableCell } from '@/vdb/components/ui/table.js';
import { VariablesOf } from '@/vdb/graphql/graphql.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { DashboardScope, useScope } from '@/vdb/hooks/use-scope.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { z } from '@/vdb/lib/zod.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { type ReactNode, useId, useLayoutEffect, useRef } from 'react';
import { Control, Controller, useFormContext } from 'react-hook-form';
import { toast } from 'sonner';

import { StorePicker } from '../../../../common/settings-store/store-picker.js';
import { createProductVariantsDocument } from '../products.graphql.js';
import { GeneratedVariant } from '../utils/variant-combinations.js';

import { useVariantPricing, type VariantPricing } from './use-variant-pricing.js';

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

export function useVariantGenerationDefaults(productId: string) {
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
    const pricing = useVariantPricing(productId);
    return { defaultLanguageCode, currencyCode: pricing.currencyCode, pricing };
}

type VariantDestination = Pick<VariantPricing, 'currencyCode' | 'stockLocation' | 'sendsStock'>;

function buildStockInput(stock: string, { stockLocation, sendsStock }: VariantDestination) {
    if (!sendsStock || !stock.trim()) return {};
    const stockOnHand = Number(stock);
    // With several locations, the server records the stock in the default location of the
    // Store or Seller.
    return stockLocation
        ? { stockLevels: [{ stockLocationId: stockLocation.id, stockOnHand }] }
        : { stockOnHand };
}

export function buildVariantPriceAndStock(
    fields: { price: string; stock: string },
    pricing: VariantDestination,
): Pick<CreateProductVariantInput, 'prices' | 'stockLevels' | 'stockOnHand' | 'copyPricesToListedStores'> {
    const { currencyCode } = pricing;
    return {
        copyPricesToListedStores: false,
        ...(currencyCode && fields.price.trim()
            ? { prices: [{ currencyCode, price: Number(fields.price) }] }
            : {}),
        ...buildStockInput(fields.stock, pricing),
    };
}

function PriceDestination({ target }: Readonly<{ target: DashboardScope }>) {
    const { labelFor } = useScopeLabels([target]);
    const label = labelFor(target);
    return (
        <p className="text-sm text-foreground-secondary">
            {target.kind === 'SELLER' ? (
                <Trans>Seller price for {label}</Trans>
            ) : (
                <Trans>Store price for {label}</Trans>
            )}
        </p>
    );
}

// Mount after the fields so a newly visible stock control has subscribed to the form
// before the reset. All rows, including those outside the current filter, share a destination.
export function VariantDraftReset({ pricing }: Readonly<{ pricing: VariantPricing }>) {
    const { t } = useLingui();
    const { target, currencyCode, currencyCodes, loading, retry, stockLocation, sendsStock } = pricing;
    const { getValues, resetField } = useFormContext();
    const previousCurrency = useRef<string>(undefined);
    const previousLocation = useRef<string>(undefined);
    // The single location, or else the default location of the Store or Seller.
    const defaultLocation = `default:${target.sellerId ?? target.storeId ?? ''}`;
    const locationId = sendsStock ? (stockLocation?.id ?? defaultLocation) : undefined;
    // A retry can temporarily remove the currency and location. Only reset a draft when
    // its next destination is known, before painting an old amount with a new currency.
    useLayoutEffect(() => {
        if (loading || retry || !currencyCodes.length) return;
        const clearValues = (field: 'price' | 'stock') => {
            const variants = getValues('variants');
            const names = variants
                ? Object.keys(variants).map(id => `variants.${id}.${field}`)
                : [field === 'price' ? 'price' : 'stockOnHand'];
            const entered = names.filter(name => getValues(name) !== '');
            for (const name of entered) resetField(name);
            return entered.length > 0;
        };
        if (currencyCode) {
            const previous = previousCurrency.current;
            if (previous && previous !== currencyCode && clearValues('price')) {
                toast.info(
                    t`Prices cleared because the currency changed from ${previous} to ${currencyCode}.`,
                );
            }
            previousCurrency.current = currencyCode;
        }
        const previous = previousLocation.current;
        if (previous && previous !== locationId && clearValues('stock')) {
            toast.info(t`Stock cleared because the stock location changed.`);
        }
        previousLocation.current = locationId;
    }, [currencyCode, currencyCodes.length, locationId, loading, retry, getValues, resetField, t]);
    return null;
}

/** Save as (shared or Store price) and, for a Store price, the Store. Only for a global product in All Stores. */
function PriceTargetPicker({ pricing }: Readonly<{ pricing: VariantPricing }>) {
    const { t } = useLingui();
    const targetId = useId();
    const { target } = pricing;
    const items = { shared: t`Shared price`, store: t`Store price` };
    const selected = target.kind === 'STORE' ? 'store' : 'shared';
    const onValueChange = (value: string | null) => {
        if (value === 'store') pricing.setStore();
        else pricing.setShared();
    };
    return (
        <>
            <Field className="w-auto">
                <FieldLabel htmlFor={targetId}>
                    <Trans>Save as</Trans>
                </FieldLabel>
                <Select items={items} value={selected} onValueChange={onValueChange}>
                    <SelectTrigger id={targetId}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="shared">{items.shared}</SelectItem>
                        <SelectItem value="store">{items.store}</SelectItem>
                    </SelectContent>
                </Select>
            </Field>
            {target.kind === 'STORE' && (
                <FieldLabel>
                    <span className="sr-only">
                        <Trans>Store</Trans>
                    </span>
                    <StorePicker value={target.storeId} onChange={pricing.setStore} />
                </FieldLabel>
            )}
        </>
    );
}

/** Why prices cannot be entered yet, or `children` once a currency can be chosen. */
function PricingState({ pricing, children }: Readonly<{ pricing: VariantPricing; children: ReactNode }>) {
    const { target, currencyCodes, loading, retry, missingProduct, denied, needsStore } = pricing;
    if (loading) {
        return <LoadingState variant="spinner" />;
    }
    if (retry) {
        return (
            <ErrorState
                size="sm"
                title={<Trans>Could not load pricing and stock</Trans>}
                onRetry={retry}
                retryLabel={<Trans>Retry</Trans>}
            />
        );
    }
    if (missingProduct) {
        return <ErrorState size="sm" title={<Trans>Product not found</Trans>} />;
    }
    if (denied) {
        return (
            <ErrorState
                size="sm"
                title={<Trans>Ask an administrator for access to create variants and view prices.</Trans>}
            />
        );
    }
    if (needsStore) {
        return (
            <p className="text-sm text-muted-foreground">
                <Trans>Choose a Store to set its price.</Trans>
            </p>
        );
    }
    if (!currencyCodes.length) {
        const title =
            target.kind === 'SELLER' ? (
                <Trans>Set up a base price list for this Seller first.</Trans>
            ) : (
                <Trans>Set up a Market with a currency first.</Trans>
            );
        return <ErrorState size="sm" title={title} />;
    }
    return <>{children}</>;
}

/** The destination, the currency (when there is a choice) and the stock location. */
function PriceCurrencyFields({ pricing }: Readonly<{ pricing: VariantPricing }>) {
    const { t } = useLingui();
    const currencyId = useId();
    const { formatCurrencyName } = useLocalFormat();
    const { target, picksTarget, currencyCodes, currencyCode } = pricing;
    const locationName = pricing.stockLocation?.name;
    const showsDestination = !picksTarget && target.kind !== 'GLOBAL';
    const showsCurrency = currencyCodes.length > 1 || !currencyCode;
    return (
        <>
            {showsDestination && <PriceDestination target={target} />}
            {showsCurrency && (
                <Field className="w-auto min-w-40 flex-1" data-testid="variant-price-currency">
                    <FieldLabel htmlFor={currencyId}>
                        <Trans>Currency</Trans>
                    </FieldLabel>
                    <MultiSelect
                        id={currencyId}
                        value={currencyCode ?? ''}
                        multiple={false}
                        onChange={pricing.setCurrencyCode}
                        placeholder={t`Select a currency`}
                        items={currencyCodes.map(code => ({
                            value: code,
                            label: formatCurrencyName(code),
                        }))}
                    />
                </Field>
            )}
            {locationName && (
                <p className="min-w-0 break-words text-sm text-foreground-secondary">
                    <Trans>Stock at {locationName}</Trans>
                </p>
            )}
        </>
    );
}

export function VariantPriceCurrencyPicker({ pricing }: Readonly<{ pricing: VariantPricing }>) {
    return (
        <div className="flex flex-wrap items-end gap-3 empty:hidden">
            {pricing.picksTarget && <PriceTargetPicker pricing={pricing} />}
            <PricingState pricing={pricing}>
                <PriceCurrencyFields pricing={pricing} />
            </PricingState>
        </div>
    );
}

export const STOCK_ON_HAND_ERROR = 'Stock must be a non-negative integer';

/** An empty stock field sends no stock level. Otherwise it must be a whole number, zero or more. */
export function isValidStockOnHand(value: string) {
    const stock = Number(value);
    return value === '' || (Number.isInteger(stock) && stock >= 0);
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
        if (!data.sku.trim()) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: 'SKU is required',
                path: ['sku'],
            });
        }
        if (data.price !== '' && (!Number.isSafeInteger(Number(data.price)) || Number(data.price) < 0)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: 'Price must be a non-negative number',
                path: ['price'],
            });
        }
        if (!isValidStockOnHand(data.stock)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: STOCK_ON_HAND_ERROR,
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
        pricing: VariantDestination;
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
 * A MoneyInput for a price held as a minor-unit string, where an empty string leaves the new
 * variant without a price. Until a currency is chosen it is disabled and shows no symbol.
 */
export function VariantPriceInput({
    value,
    onChange,
    currency,
    ...props
}: Readonly<
    Omit<MoneyInputProps, 'value' | 'onChange' | 'allowEmpty'> & {
        value: string;
        onChange: (value: string) => void;
    }
>) {
    return (
        <MoneyInput
            key={currency}
            {...props}
            allowEmpty
            value={value === '' ? undefined : Number(value)}
            onChange={(minorUnits?: number) => onChange(minorUnits === undefined ? '' : String(minorUnits))}
            // An empty currency hides the symbol that MoneyInput would take from the sidebar Market.
            currency={currency ?? ''}
            disabled={!currency}
        />
    );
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
    showStock,
    priceColSpan,
}: Readonly<{
    control: Control<VariantGenerationFormValues>;
    variantId: string;
    variantName: string;
    currency?: string;
    showStock: boolean;
    priceColSpan?: number;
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

            <TableCell colSpan={priceColSpan}>
                <Controller
                    control={control}
                    name={`variants.${variantId}.price`}
                    render={({ field, fieldState }) => (
                        <Field data-invalid={fieldState.invalid || undefined}>
                            <VariantPriceInput
                                {...field}
                                aria-label={fieldLabel(t`Price`)}
                                currency={currency}
                            />
                            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                        </Field>
                    )}
                />
            </TableCell>

            {showStock && (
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
                                    data-testid="variant-stock-input"
                                />
                                {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                            </Field>
                        )}
                    />
                </TableCell>
            )}
        </>
    );
}
