import { MoneyInput, type MoneyInputProps } from '@/vdb/components/data-input/money-input.js';
import { MultiSelect } from '@/vdb/components/shared/multi-select.js';
import { Field, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { TableCell } from '@/vdb/components/ui/table.js';
import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import { graphql, ResultOf, VariablesOf } from '@/vdb/graphql/graphql.js';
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
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { Control, Controller, useFormContext } from 'react-hook-form';
import { toast } from 'sonner';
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
        }
    }
`);

const variantMarketCurrenciesDocument = graphql(`
    query VariantMarketCurrencies {
        marketCurrencyCodes
    }
`);

const variantSellerCurrenciesDocument = graphql(`
    query VariantSellerCurrencies($options: PriceListListOptions!) {
        priceLists(options: $options) {
            totalItems
            items {
                id
                currencyCode
                owner {
                    kind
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

async function loadCurrencies(target: DashboardScope, signal: AbortSignal) {
    // Store base lists can outlive the last Market using their currency. Only Sellers
    // choose their base currencies independently of the current Markets.
    const headers = requestHeaders(target);
    if (target.kind !== 'SELLER') {
        const { marketCurrencyCodes } = await api.query(variantMarketCurrenciesDocument, {}, headers);
        return marketCurrencyCodes;
    }
    const currencies = new Set<PriceCurrencyCode>();
    let skip = 0;
    for (;;) {
        signal.throwIfAborted();
        const { priceLists } = await api.query(
            variantSellerCurrenciesDocument,
            { options: { skip, take: 100, sort: { id: 'ASC' }, filter: { isBase: { eq: true } } } },
            headers,
        );
        for (const { owner, currencyCode } of priceLists.items) {
            if (owner?.kind === 'SELLER' && owner.sellerId === target.sellerId) {
                currencies.add(currencyCode);
            }
        }
        skip += priceLists.items.length;
        if (skip >= priceLists.totalItems) return [...currencies].sort((a, b) => a.localeCompare(b));
        if (!priceLists.items.length) throw new Error('Incomplete price list page');
    }
}

// Reads at most two locations: stock is written only when the target has exactly one.
async function loadSingleStockLocation(target: DashboardScope, storeId: string | undefined) {
    const filter = target.sellerId
        ? { ownerSellerId: { eq: target.sellerId } }
        : { ownerStoreId: { eq: storeId } };
    const { stockLocations } = await api.query(
        variantStockLocationsDocument,
        { options: { filter, take: 2 } },
        requestHeaders(target),
    );
    return stockLocations.totalItems === 1 ? stockLocations.items[0] : null;
}

const freshOptions = {
    // The Dashboard defaults to keepPreviousData. A new product or target must not show the
    // previous one's currencies or stock location. An explicit undefined overrides that default.
    placeholderData: undefined,
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
} as const;

type VariantOwner = NonNullable<ResultOf<typeof variantOwnerDocument>['product']>['owner'];
type CurrencyPick = { identity: string; targetKey: string; code: string };
type TrackedQuery = { isPending: boolean; isFetching: boolean; isError: boolean; refetch: () => unknown };

/**
 * The scope that receives the prices and stock. A Store's or Seller's product always uses its
 * owner. A global product uses the Store chosen in the form, or else the sidebar scope.
 */
function resolveTarget(
    scope: DashboardScope | undefined,
    owner: VariantOwner | undefined,
    chosenStore: { storeId?: string } | undefined,
): DashboardScope {
    if (owner?.kind === 'SELLER') return { kind: 'SELLER', sellerId: owner.sellerId ?? undefined };
    if (owner?.kind === 'STORE') {
        // The sidebar's own Store keeps its Market.
        const sidebarStore = scope?.kind === 'STORE' && scope.storeId === owner.storeId;
        return sidebarStore ? scope : { kind: 'STORE', storeId: owner.storeId ?? undefined };
    }
    if (chosenStore) return { kind: 'STORE', storeId: chosenStore.storeId };
    return scope ?? { kind: 'GLOBAL' };
}

// The form's write scope can differ from the sidebar, including for a fixed owner.
function getTargetAccess(
    target: DashboardScope,
    scopes: Parameters<typeof hasAllowedPermissionInScope>[0],
    permissionScopes: Parameters<typeof hasAllowedPermissionInScope>[3],
) {
    const permitted = (permissions: string[]) =>
        hasAllowedPermissionInScope(scopes, target, permissions, permissionScopes);
    return {
        canWrite: permitted(['UpdateCatalog', 'UpdateProduct']),
        canReadCurrencies: target.kind !== 'SELLER' || permitted(['ReadCatalog', 'ReadPriceList']),
        canSetStock: permitted(['ReadCatalog', 'ReadStockLocation']) && permitted(['UpdateStockLocation']),
    };
}

/** A Store or Seller target needs its ID before it can be priced. */
function isCompleteTarget(target: DashboardScope) {
    if (target.kind === 'STORE') return !!target.storeId;
    if (target.kind === 'SELLER') return !!target.sellerId;
    return true;
}

/**
 * The currency picked for this product and target. Until one is picked: the only currency
 * offered, or else the `preferred` one when it is offered.
 */
function pickCurrency<T extends string>(
    codes: readonly T[],
    picked: CurrencyPick | undefined,
    identity: string,
    targetKey: string,
    preferred: string | undefined,
) {
    const current = picked?.identity === identity && picked.targetKey === targetKey;
    if (current) return codes.find(code => code === picked.code);
    if (codes.length === 1) return codes[0];
    return codes.find(code => code === preferred);
}

/** The sidebar Market's currency, when the prices go to the Store that the sidebar shows. */
function getSidebarCurrency(
    scope: DashboardScope | undefined,
    target: DashboardScope,
    sidebar: Pick<ReturnType<typeof useScope>, 'market' | 'store'>,
) {
    const sidebarStore =
        scope?.kind === 'STORE' && target.kind === 'STORE' && scope.storeId === target.storeId;
    if (!sidebarStore) return undefined;
    return sidebar.market?.currencyCode ?? sidebar.store?.defaultMarket?.currencyCode;
}

function isLoading(queries: ReadonlyArray<readonly [enabled: boolean, query: TrackedQuery]>) {
    return queries.some(([enabled, query]) => enabled && (query.isPending || query.isFetching));
}

/** The first enabled query that failed, so that the form can offer to retry it. */
function firstFailed(queries: ReadonlyArray<readonly [enabled: boolean, query: TrackedQuery]>) {
    return queries.find(([enabled, query]) => enabled && query.isError)?.[1];
}

export function useVariantPricing(productId: string) {
    const { scope, market, store, isLoading: scopeLoading } = useScope();
    const { user, scopes } = useAuth();
    const permissionScopes = usePermissionScopesByName();
    const { hasPermissions, permissionsLoaded } = usePermissions();
    const canUpdate = hasPermissions(['UpdateCatalog', 'UpdateProduct']);
    const ready = !!scope && !scopeLoading && permissionsLoaded;
    const context = [user?.id, productId, getScopeKey(scope), canUpdate];
    const product = useQuery({
        ...freshOptions,
        queryKey: ['variantOwner', ...context],
        enabled: ready && canUpdate,
        queryFn: () => api.query(variantOwnerDocument, { productId }, scope && requestHeaders(scope)),
    });
    const owner = product.data?.product?.owner;
    const active = product.data?.activeScope;
    // The product can be missing or outside the sidebar scope. That is not a permission problem.
    const missingProduct = product.isSuccess && !product.data.product;
    const { isEditable } = useEditableBaseData(owner, ['CreateCatalog', 'CreateProduct']);
    const allowed = canUpdate && isEditable;
    const picksTarget = allowed && owner?.kind === 'GLOBAL' && active?.isGlobal && !active.store;
    const identity = JSON.stringify([...context, owner, active]);
    const [choice, setChoice] = useState<{ identity: string; storeId?: string }>();
    const storePrice = picksTarget && choice?.identity === identity;
    const target = resolveTarget(scope, owner, storePrice ? choice : undefined);
    const access = getTargetAccess(target, scopes, permissionScopes);
    const canWrite = allowed && access.canWrite;
    const { canReadCurrencies, canSetStock } = access;
    const needsStore = target.kind === 'STORE' && !target.storeId;
    const ownerSettled = !product.isFetching && !product.isError;
    const hasTarget =
        ready && canWrite && canReadCurrencies && ownerSettled && !!owner && isCompleteTarget(target);
    const targetKey = getScopeKey(target);
    const prices = useQuery({
        ...freshOptions,
        queryKey: ['variantPriceCurrencies', ...context, targetKey],
        enabled: hasTarget,
        queryFn: ({ signal }) => loadCurrencies(target, signal),
    });
    const currencyCodes = hasTarget && prices.isSuccess && !prices.isFetching ? prices.data : [];
    const [picked, setPicked] = useState<CurrencyPick>();
    const preferredCurrency = getSidebarCurrency(scope, target, { market, store });
    const currencyCode = pickCurrency(currencyCodes, picked, identity, targetKey, preferredCurrency);
    const storeId = target.kind === 'GLOBAL' ? active?.store?.id : target.storeId;
    const checkStock = hasTarget && canSetStock && !!(storeId || target.sellerId);
    const stock = useQuery({
        ...freshOptions,
        queryKey: ['variantStockLocations', ...context, targetKey, storeId],
        enabled: checkStock,
        queryFn: () => loadSingleStockLocation(target, storeId),
    });
    const queries = [
        [canUpdate, product],
        [hasTarget, prices],
        [checkStock, stock],
    ] as const;
    const loading = !ready || isLoading(queries);
    const failed = firstFailed(queries);
    const settled = hasTarget && !loading && !failed;
    const stockLocation = settled && checkStock && currencyCodes.length ? stock.data : undefined;
    const canCreate = settled && !!currencyCode;
    return {
        target,
        picksTarget,
        needsStore,
        setShared: () => setChoice(undefined),
        setStore: (storeId?: string) => setChoice({ identity, storeId }),
        currencyCodes,
        currencyCode: settled ? currencyCode : undefined,
        setCurrencyCode: (code: string) => setPicked({ identity, targetKey, code }),
        loading,
        retry: failed ? () => void failed.refetch() : undefined,
        missingProduct,
        denied: !canWrite || !canReadCurrencies,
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
): Pick<CreateProductVariantInput, 'prices' | 'stockLevels' | 'copyPricesToListedStores'> {
    const { currencyCode, stockLocation } = pricing;
    return {
        copyPricesToListedStores: false,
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

// Mount after the fields so a newly visible stock control has subscribed to the form
// before the reset. All rows, including those outside the current filter, share a destination.
export function VariantDraftReset({ pricing }: Readonly<{ pricing: VariantPricing }>) {
    const { t } = useLingui();
    const { currencyCode, currencyCodes, loading, retry } = pricing;
    const { getValues, resetField } = useFormContext();
    const previousCurrency = useRef<string>(undefined);
    const previousLocation = useRef<string>(undefined);
    const locationId = pricing.stockLocation?.id;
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
 * The API's message for an error the user can act on, such as a duplicate SKU, a missing
 * permission or an amount out of range. Undefined for an unexpected error, whose text is internal.
 */
export function getUserFacingErrorMessage(error: unknown) {
    const code = (error as { extensions?: { code?: unknown } } | null)?.extensions?.code;
    if (typeof code !== 'string' || code === 'INTERNAL_SERVER_ERROR') return undefined;
    return (error as Error).message || undefined;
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
    const { t } = useLingui();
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
            placeholder={t`None`}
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
