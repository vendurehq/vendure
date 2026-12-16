import { AffixedInput, type AffixedInputProps } from '@/vdb/components/data-input/affixed-input.js';
import { formatMoneyInputValue, getMoneyInputStep } from '@/vdb/components/data-input/money-input-utils.js';
import { MultiSelect } from '@/vdb/components/shared/multi-select.js';
import { Field, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { TableCell } from '@/vdb/components/ui/table.js';
import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { graphql, VariablesOf } from '@/vdb/graphql/graphql.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useEditableBaseData } from '@/vdb/hooks/use-editable-base-data.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { usePermissionScopesByName } from '@/vdb/hooks/use-permission-scopes-by-name.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScopeLabels } from '@/vdb/hooks/use-scope-labels.js';
import { DashboardScope, useScope } from '@/vdb/hooks/use-scope.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { z } from '@/vdb/lib/zod.js';
import { hasAllowedPermissionInScope } from '@/vdb/utils/permissions-in-store.js';
import { getScopeHeaders, getScopeKey } from '@/vdb/utils/scope.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Control, Controller, useFormContext } from 'react-hook-form';
import { uiConfig } from 'virtual:vendure-ui-config';

import { StorePicker } from '../../../../common/settings-store/store-picker.js';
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

const variantOwnerDocument = graphql(`
    query VariantOwner($productId: ID!) {
        product(id: $productId) {
            id
            owner {
                kind
                storeId
                sellerId
            }
        }
        activeScope {
            isGlobal
            store {
                id
            }
            market {
                currencyCode
            }
        }
    }
`);

const variantPriceCurrenciesDocument = graphql(`
    query VariantPriceCurrencies($options: PriceListListOptions!) {
        priceLists(options: $options) {
            totalItems
            items {
                id
                currencyCode
                owner {
                    kind
                    storeId
                    sellerId
                }
            }
        }
    }
`);

const variantStockLocationsDocument = graphql(`
    query VariantStockLocations($options: StockLocationListOptions!) {
        stockLocations(options: $options) {
            totalItems
            items {
                id
                name
            }
        }
    }
`);

type PriceCurrencyCode = NonNullable<
    NonNullable<CreateProductVariantInput['prices']>[number]
>['currencyCode'];
export type VariantPricing = ReturnType<typeof useVariantPricing>;

function requestHeaders(target: DashboardScope) {
    return target.kind === 'GLOBAL' ? WITHOUT_SCOPE_HEADERS : getScopeHeaders(target, uiConfig.api);
}

// A Store has one base list per Market currency. In All Stores this gives us the union in a
// single paged query, even before a shared price exists. Seller lists never supply that union.
async function loadCurrencies(target: DashboardScope, signal: AbortSignal) {
    const currencies = new Set<PriceCurrencyCode>();
    let skip = 0;
    for (;;) {
        signal.throwIfAborted();
        const { priceLists } = await api.query(
            variantPriceCurrenciesDocument,
            { options: { skip, take: 100, sort: { id: 'ASC' }, filter: { isBase: { eq: true } } } },
            requestHeaders(target),
        );
        for (const { owner, currencyCode } of priceLists.items) {
            const matches =
                target.kind === 'SELLER'
                    ? owner?.kind === 'SELLER' && owner.sellerId === target.sellerId
                    : owner?.kind === 'STORE' &&
                      (target.kind === 'GLOBAL' || owner.storeId === target.storeId);
            if (matches) currencies.add(currencyCode);
        }
        skip += priceLists.items.length;
        if (skip >= priceLists.totalItems) return [...currencies].sort();
        if (!priceLists.items.length) throw new Error('Incomplete price list page');
    }
}

const freshOptions = {
    placeholderData: undefined,
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
} as const;

export function useVariantPricing(productId: string) {
    const { scope, isLoading } = useScope();
    const { user, scopes } = useAuth();
    const permissionScopes = usePermissionScopesByName();
    const { hasPermissions, permissionsLoaded } = usePermissions();
    const canUpdate = hasPermissions(['UpdateCatalog', 'UpdateProduct']);
    const ready = !!scope && !isLoading && permissionsLoaded;
    const context = [user?.id, productId, getScopeKey(scope), canUpdate];
    const product = useQuery({
        ...freshOptions,
        queryKey: ['variantOwner', ...context],
        enabled: ready && canUpdate,
        queryFn: () => api.query(variantOwnerDocument, { productId }, scope && requestHeaders(scope)),
    });
    const owner = product.data?.product?.owner;
    const active = product.data?.activeScope;
    const { isEditable } = useEditableBaseData(owner, ['CreateCatalog', 'CreateProduct']);
    const allowed = canUpdate && isEditable && !!owner;
    const picksTarget = allowed && owner.kind === 'GLOBAL' && active?.isGlobal && !active.store;
    const identity = JSON.stringify([...context, owner, active]);
    const [choice, setChoice] = useState<{ identity: string; storeId?: string }>();
    const storePrice = picksTarget && choice?.identity === identity;
    let target: DashboardScope = scope ?? { kind: 'GLOBAL' };
    if (owner?.kind === 'SELLER') {
        target = { kind: 'SELLER', sellerId: owner.sellerId ?? undefined };
    } else if (owner?.kind === 'STORE') {
        target = { kind: 'STORE', storeId: owner.storeId ?? undefined };
    } else if (storePrice) {
        target = { kind: 'STORE', storeId: choice.storeId };
    }
    // The form's write scope can differ from the sidebar, including for a fixed owner.
    const permitted = (permissions: string[]) =>
        hasAllowedPermissionInScope(scopes, target, permissions, permissionScopes);
    const canWrite = allowed && permitted(['UpdateCatalog', 'UpdateProduct']);
    const canReadPrices = permitted(['ReadCatalog', 'ReadPriceList']);
    const canSetStock = permitted(['ReadCatalog', 'ReadStockLocation']) && permitted(['UpdateStockLocation']);
    const needsStore = target.kind === 'STORE' && !target.storeId;
    const hasTarget =
        ready &&
        canWrite &&
        !product.isFetching &&
        !product.isError &&
        !needsStore &&
        (target.kind !== 'SELLER' || !!target.sellerId);
    const targetKey = getScopeKey(target);
    const prices = useQuery({
        ...freshOptions,
        queryKey: ['variantPriceCurrencies', ...context, targetKey],
        enabled: hasTarget && canReadPrices,
        queryFn: ({ signal }) => loadCurrencies(target, signal),
    });
    // The active Market remains usable by a product editor who cannot list price lists.
    const activeCurrency =
        target.kind !== 'SELLER' && (target.kind === 'GLOBAL' || target.storeId === active?.store?.id)
            ? active?.market?.currencyCode
            : undefined;
    const currencyCodes = canReadPrices ? (prices.data ?? []) : activeCurrency ? [activeCurrency] : [];
    const [picked, setPicked] = useState<{ identity: string; targetKey: string; code: string }>();
    const selection =
        picked?.identity === identity && picked.targetKey === targetKey ? picked.code : undefined;
    const currencyCode =
        !selection && currencyCodes.length === 1
            ? currencyCodes[0]
            : currencyCodes.find(code => code === selection);
    const storeId = target.kind === 'GLOBAL' ? active?.store?.id : target.storeId;
    const sellerId = target.sellerId;
    const checkStock = hasTarget && canSetStock && !!(storeId || sellerId);
    const stock = useQuery({
        ...freshOptions,
        queryKey: ['variantStockLocations', ...context, targetKey, storeId],
        enabled: checkStock,
        queryFn: async () => {
            const filter = sellerId ? { ownerSellerId: { eq: sellerId } } : { ownerStoreId: { eq: storeId } };
            const { stockLocations } = await api.query(
                variantStockLocationsDocument,
                { options: { filter, take: 2 } },
                requestHeaders(target),
            );
            return stockLocations.totalItems === 1 ? stockLocations.items[0] : null;
        },
    });
    const loading =
        !ready ||
        (canUpdate && (product.isPending || product.isFetching)) ||
        (hasTarget && canReadPrices && (prices.isPending || prices.isFetching)) ||
        (checkStock && (stock.isPending || stock.isFetching));
    const failed =
        canUpdate && product.isError
            ? product
            : hasTarget && canReadPrices && prices.isError
              ? prices
              : checkStock && stock.isError
                ? stock
                : undefined;
    const stockLocation = checkStock && !loading && !failed ? stock.data : undefined;
    const canCreate = hasTarget && !loading && !failed && !!currencyCode;
    return {
        target,
        picksTarget,
        needsStore,
        setShared: () => setChoice(undefined),
        setStore: (storeId?: string) => setChoice({ identity, storeId }),
        currencyCodes,
        currencyCode: hasTarget && !loading && !failed ? currencyCode : undefined,
        setCurrencyCode: (code: string) => setPicked({ identity, targetKey, code }),
        loading,
        retry: failed ? () => void failed.refetch() : undefined,
        denied: !canWrite || (!canReadPrices && !activeCurrency && !needsStore),
        canCreate,
        stockLocation,
        sendsStock: !!stockLocation,
        createVariants: (variables: VariablesOf<typeof createProductVariantsDocument>) => {
            if (!canCreate) throw new Error('Variant pricing is not ready');
            return api.mutate(createProductVariantsDocument, variables, requestHeaders(target));
        },
    };
}

type VariantDestination = Pick<VariantPricing, 'currencyCode' | 'stockLocation'>;

export function buildVariantPriceAndStock(
    fields: { price: string; stock: string },
    pricing: VariantDestination,
): Pick<CreateProductVariantInput, 'prices' | 'stockLevels'> {
    const { currencyCode, stockLocation } = pricing;
    return {
        ...(currencyCode && fields.price.trim()
            ? { prices: [{ currencyCode, price: Number(fields.price) }] }
            : {}),
        ...(stockLocation && fields.stock.trim()
            ? { stockLevels: [{ stockLocationId: stockLocation.id, stockOnHand: Number(fields.stock) }] }
            : {}),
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

export function VariantPriceCurrencyPicker({ pricing }: Readonly<{ pricing: VariantPricing }>) {
    const { t } = useLingui();
    const { target, picksTarget, currencyCodes, loading, retry, denied, needsStore } = pricing;
    const targetId = useId();
    const currencyId = useId();
    const { formatCurrencyName } = useLocalFormat();
    const { getValues, resetField } = useFormContext();
    const previousLocation = useRef<string>(undefined);
    const locationId = pricing.stockLocation?.id;
    // Keep quantities on a retry, but never carry them to a different warehouse.
    useEffect(() => {
        if (!locationId) return;
        if (previousLocation.current && previousLocation.current !== locationId) {
            const variants = getValues('variants');
            if (variants) {
                for (const id of Object.keys(variants)) resetField(`variants.${id}.stock`);
            } else {
                resetField('stockOnHand');
            }
        }
        previousLocation.current = locationId;
    }, [locationId, getValues, resetField]);
    const items = { shared: t`Shared price`, store: t`Store price` };
    return (
        <div className="flex flex-wrap items-end gap-3 empty:hidden">
            {picksTarget && (
                <Field className="w-auto">
                    <FieldLabel htmlFor={targetId}>
                        <Trans>Save as</Trans>
                    </FieldLabel>
                    <Select
                        items={items}
                        value={target.kind === 'STORE' ? 'store' : 'shared'}
                        onValueChange={value =>
                            value === 'store' ? pricing.setStore() : pricing.setShared()
                        }
                    >
                        <SelectTrigger id={targetId}>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="shared">{items.shared}</SelectItem>
                            <SelectItem value="store">{items.store}</SelectItem>
                        </SelectContent>
                    </Select>
                </Field>
            )}
            {picksTarget && target.kind === 'STORE' && (
                <FieldLabel>
                    <span className="sr-only">
                        <Trans>Store</Trans>
                    </span>
                    <StorePicker value={target.storeId} onChange={pricing.setStore} />
                </FieldLabel>
            )}
            {loading ? (
                <LoadingState variant="spinner" />
            ) : retry ? (
                <ErrorState
                    size="sm"
                    title={<Trans>Could not load pricing and stock</Trans>}
                    onRetry={retry}
                    retryLabel={<Trans>Retry</Trans>}
                />
            ) : denied ? (
                <ErrorState
                    size="sm"
                    title={<Trans>Ask an administrator for access to create variants and view prices.</Trans>}
                />
            ) : needsStore ? (
                <p className="text-sm text-muted-foreground">
                    <Trans>Choose a Store to set its price.</Trans>
                </p>
            ) : !currencyCodes.length ? (
                <ErrorState
                    size="sm"
                    title={
                        target.kind === 'SELLER' ? (
                            <Trans>Set up a base price list for this Seller first.</Trans>
                        ) : (
                            <Trans>Set up a Market with a currency first.</Trans>
                        )
                    }
                />
            ) : (
                <>
                    {!picksTarget && target.kind !== 'GLOBAL' && <PriceDestination target={target} />}
                    {(currencyCodes.length > 1 || !pricing.currencyCode) && (
                        <Field className="w-auto min-w-0 flex-1" data-testid="variant-price-currency">
                            <FieldLabel htmlFor={currencyId}>
                                <Trans>Currency</Trans>
                            </FieldLabel>
                            <MultiSelect
                                id={currencyId}
                                value={pricing.currencyCode ?? ''}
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
                </>
            )}
        </div>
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

// MoneyInput turns an empty field into zero on blur. Here a blank amount leaves the new
// variant unpriced, while an explicit zero creates a free price.
export function VariantPriceInput({
    value,
    onChange,
    currency,
    ...props
}: Readonly<{
    name: string;
    ref: AffixedInputProps['ref'];
    value: string;
    onChange: (value: string) => void;
    currency?: string;
    'aria-label'?: string;
    onBlur: () => void;
}>) {
    const { t } = useLingui();
    const { toMinorUnits } = useLocalFormat();
    const precision = useServerConfig()?.moneyStrategyPrecision ?? 2;
    const [draft, setDraft] = useState<string>();
    return (
        <AffixedInput
            {...props}
            inputMode="decimal"
            value={draft ?? (value ? formatMoneyInputValue(Number(value), precision) : '')}
            placeholder={t`None`}
            onKeyDown={event => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                const current = Number(draft ?? formatMoneyInputValue(Number(value), precision));
                const step = getMoneyInputStep(precision);
                const next = toMinorUnits(current + (event.key === 'ArrowUp' ? step : -step));
                if (Number.isSafeInteger(next) && next >= 0) {
                    setDraft(formatMoneyInputValue(next, precision));
                    onChange(String(next));
                }
            }}
            suffix={currency}
            onChange={event => {
                const text = event.target.value.replace(',', '.');
                if (!/^\d*\.?\d*$/.test(text) || (text.split('.')[1]?.length ?? 0) > precision) return;
                setDraft(text);
                onChange(text && text !== '.' ? String(toMinorUnits(Number(text))) : '');
            }}
            onBlur={() => {
                setDraft(undefined);
                props.onBlur();
            }}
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
            <TableCell className={variantName ? 'min-w-32' : 'min-w-20'}>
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

            <TableCell className="min-w-32">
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
