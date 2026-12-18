import { MoneyInput } from '@/vdb/components/data-input/money-input.js';
import { DetailPageSkeleton } from '@/vdb/components/layout/route-pending.js';
import { applyControlProps } from '@/vdb/components/shared/apply-control-props.js';
import { AssignedFacetValues } from '@/vdb/components/shared/assigned-facet-values.js';
import { BaseDataOwnerNotice } from '@/vdb/components/shared/base-data-owner-notice.js';
import { CustomFieldsForm } from '@/vdb/components/shared/custom-fields-form.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { NavigationConfirmation } from '@/vdb/components/shared/navigation-confirmation.js';
import { ProductVariantStoreListingsBlock } from '@/vdb/components/shared/store-listings-block.js';
import { TaxCategorySelector } from '@/vdb/components/shared/tax-category-selector.js';
import { TranslatableFormFieldWrapper } from '@/vdb/components/shared/translatable-form-field.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { Separator } from '@/vdb/components/ui/separator.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { Switch } from '@/vdb/components/ui/switch.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import {
    CustomFieldsPageBlock,
    DetailFormGrid,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { detailPageRouteLoader } from '@/vdb/framework/page/detail-page-route-loader.js';
import type { DetailPageSkeletonLayout } from '@/vdb/framework/page/detail-page-skeleton.js';
import { dropUnchangedTranslationRows } from '@/vdb/framework/page/strip-unchanged-translations.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { useDefaultLanguageCode } from '@/vdb/hooks/use-default-language-code.js';
import { useEditableBaseData } from '@/vdb/hooks/use-editable-base-data.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useMarketPicker } from '@/vdb/hooks/use-market-picker.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { VariablesOf } from 'gql.tada';
import { Settings2, Trash } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import { ScopeStorePicker } from '../../../common/scope-store-picker.js';
import { StoreSearchScope, useLocalStoreSearch } from '../../../common/store-search-scope.js';
import {
    getLocationStoreScope,
    getLocationStoreSearch,
    storeSearchRouteOptions,
} from '../../../common/store-search.js';
import { useVariantPricesSettled } from '../_price-lists/hooks/use-variant-price-lists.js';
import { AssetsBlockAnchor, MainFormAssetsField } from '../components/main-form-assets.js';

import { AddCurrencyDropdown } from './components/add-currency-dropdown.js';
import { AddStockLocationDropdown } from './components/add-stock-location-dropdown.js';
import { usePricesRevision } from './components/use-prices-revision.js';
import { useVariantPriceEditor } from './components/use-variant-price-editor.js';
import {
    VARIANT_PRICES_ANCHOR,
    VARIANT_STOCK_ANCHOR,
    VARIANT_STORES_ANCHOR,
    VariantAvailability,
} from './components/variant-availability.js';
import { VariantOptionSelect } from './components/variant-option-select.js';
import { VariantPriceDetail } from './components/variant-price-detail.js';
import { VariantPriceLists, VariantPriceListsAnchor } from './components/variant-price-lists.js';
import {
    createProductOptionDocument,
    createProductVariantDocument,
    productOptionSlugForEntityDocument,
    productVariantDetailDocument,
    stockLocationsQueryDocument,
    updateProductVariantDocument,
} from './product-variants.graphql.js';
import { findConflictingVariant } from './utils/combination-validation.js';
import { getChangedStockLevels, StockLevelInput } from './utils/stock-levels.js';
import { getSaleableStock, resolveEffectiveStockSettings } from './utils/stock-settings.js';
import { savePricesThenVariant } from './utils/variant-price-save.js';

const pageId = 'product-variant-detail';

const pendingSkeleton: DetailPageSkeletonLayout = {
    pageId,
    blocks: [
        { column: 'side', blockId: 'options', content: 'list', rows: 4, title: true },
        // The assets are in the main-form card, under the name and SKU.
        { column: 'main', blockId: 'main-form', media: true, translated: true },
        {
            column: 'main',
            blockId: 'custom-fields',
            content: 'custom-fields',
            entityType: 'ProductVariant',
        },
        { column: 'main', blockId: 'price-and-tax', rows: 2, title: true },
        { column: 'main', blockId: 'stock', rows: 4, title: true },
        { column: 'main', blockId: 'variant-stores', content: 'list', rows: 2, title: true },
        { column: 'main', blockId: 'variant-availability', content: 'list', rows: 2, title: true },
        { column: 'side', blockId: 'facet-values', content: 'field', title: true },
    ],
};

export const Route = createFileRoute('/_authenticated/_product-variants/product-variants_/$id')({
    component: ProductVariantDetailRoute,
    staticData: {
        // OSS-1725: the trail while the variant loads. The breadcrumb of the loader fills in
        // the product and the variant.
        pendingBreadcrumb: {
            leading: [{ path: '/products', label: <Trans>Products</Trans> }],
            entityCrumbs: 2,
        },
        pendingSkeleton,
    },
    // The Store of the page's picker, or of a link from a list of another Store
    ...storeSearchRouteOptions,
    loader: detailPageRouteLoader({
        pageId,
        localScope: getLocationStoreScope,
        queryDocument: () =>
            addCustomFields(productVariantDetailDocument, {
                includeNestedFragments: ['ProductVariantPrice'],
            }),
        breadcrumb(isNew, entity, location) {
            // A new variant has no parent entity yet, so fall back to the variants list.
            if (isNew) {
                return [
                    { path: '/product-variants', label: <Trans>Product Variants</Trans> },
                    <Trans>New product variant</Trans>,
                ];
            }
            // For existing variants always link back to the parent product, regardless of
            // entry point (?from=product or the standalone variants list).
            return [
                { path: '/products', label: <Trans>Products</Trans> },
                {
                    path: `/products/${entity?.product.id}`,
                    label: entity?.product.name ?? '',
                    search: getLocationStoreSearch(location),
                },
                entity?.name,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

/**
 * The variant page runs in the Store of its `store` search param, which its Store picker sets: the
 * prices, stock, Store listings and availability are that Store's. Without one, the page works in
 * the Dashboard's scope.
 */
function ProductVariantDetailRoute() {
    return (
        <StoreSearchScope>
            <ProductVariantDetailPage />
        </StoreSearchScope>
    );
}

type PriceInput = NonNullable<VariablesOf<typeof updateProductVariantDocument>['input']['prices']>[number];

function ProductVariantDetailPage() {
    const { id } = Route.useParams();
    const { store } = Route.useSearch();
    // The price editor is in the Price and tax card, and its height depends on the prices.
    // Keep the skeleton until they load, so the cards below do not move when they arrive.
    // Once drawn, the page stays: a later reload of the prices shows in the editor.
    const pricesSettled = useVariantPricesSettled(id === NEW_ENTITY_PATH ? undefined : id);
    const [drawn, setDrawn] = useState<string>();
    if (pricesSettled && drawn !== id) {
        setDrawn(id);
    }
    if (!pricesSettled && drawn !== id) {
        return <DetailPageSkeleton layout={pendingSkeleton} />;
    }
    // Another Store is another form: its prices, stock and drafts
    return <ProductVariantForm key={`${id}:${store ?? ''}`} />;
}

function ProductVariantForm() {
    const params = Route.useParams();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();
    const { isGlobal, store, market, isLoading: isScopeLoading } = useScope();
    const { markets } = useMarketPicker();
    const { hasPermissions } = usePermissions();
    // Inline option creation calls createProductOption, which requires create permissions
    // server-side — gate the create-new path so it fails with a clear message, not a toast.
    const canUpdateVariant = hasPermissions(['UpdateProduct', 'UpdateCatalog']);
    const canCreateOptions = hasPermissions(['CreateProduct', 'CreateCatalog']);
    const scopedApi = useScopedApi();
    const localQueryKey = useLocalScope()?.queryKey;
    const storeSearch = useLocalStoreSearch();

    const { data: stockLocationsData } = useQuery({
        queryKey: ['stockLocations', localQueryKey],
        queryFn: () => scopedApi.query(stockLocationsQueryDocument, {}),
    });

    // Free-text value per option group (the source of truth for the option comboboxes).
    // An entry equal to an existing option's name reassigns to it; any other non-empty
    // value is created as a new option on save.
    const [optionTextByGroup, setOptionTextByGroup] = useState<Record<string, string>>({});
    const [duplicateOptionsError, setDuplicateOptionsError] = useState<string | null>(null);
    const [isSavingOptions, setIsSavingOptions] = useState(false);

    // Holds the stock levels as loaded into the form, so the update transform can
    // tell which ones the admin actually edited (see #4803).
    const originalStockLevelsRef = useRef<StockLevelInput[] | undefined>(undefined);

    const pricesSaved = useRef(false);
    const saving = useRef(false);
    // Counts the saves of the variant, so the availability card checks it again. Saved prices
    // count through `pricesRevision`.
    const [savedRevision, setSavedRevision] = useState(0);
    const { form, submitHandler, entity, isPending, resetForm, refreshEntity } = useDetailPage({
        pageId,
        queryDocument: addCustomFields(productVariantDetailDocument, {
            includeNestedFragments: ['ProductVariantPrice'],
        }),
        createDocument: createProductVariantDocument,
        updateDocument: updateProductVariantDocument,
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                enabled: entity.enabled,
                sku: entity.sku,
                optionIds: entity.options.map(option => option.id),
                featuredAssetId: entity.featuredAsset?.id,
                assetIds: entity.assets.map(asset => asset.id),
                facetValueIds: entity.facetValues.map(facetValue => facetValue.id),
                taxCategoryId: entity.taxCategory.id,
                price: entity.price ?? undefined,
                prices: entity.prices,
                trackInventory: entity.trackInventory,
                outOfStockThreshold: entity.outOfStockThreshold,
                useGlobalOutOfStockThreshold: entity.useGlobalOutOfStockThreshold,
                stockLevels: entity.stockLevels.map(stockLevel => ({
                    stockOnHand: stockLevel.stockOnHand,
                    stockLocationId: stockLevel.stockLocation.id,
                    trackInventory: stockLevel.trackInventory,
                })),
                translations: entity.translations.map(translation => ({
                    id: translation.id,
                    languageCode: translation.languageCode,
                    name: translation.name,
                    customFields: (translation as any).customFields,
                })),
                customFields: entity.customFields,
            };
        },
        transformUpdateInput: dropUnchangedTranslationRows(
            (): UseFormReturn<any> => form,
            (input: VariablesOf<typeof updateProductVariantDocument>['input']) => {
                // The price editor writes to explicit lists. The detail form retains
                // the scoped values for extensions but must never write them again.
                const { price: _price, prices: _prices, ...variant } = input;
                // Only send stock levels the admin actually edited — see getChangedStockLevels
                // and #4803 for why resending unchanged stock is destructive.
                const changedStockLevels = getChangedStockLevels(
                    input.stockLevels,
                    originalStockLevelsRef.current,
                );
                if (changedStockLevels.length === 0) {
                    const { stockLevels: _omittedStockLevels, ...rest } = variant;
                    return rest;
                }
                return { ...variant, stockLevels: changedStockLevels };
            },
        ),
        params: { id: params.id },
        onSuccess: data => {
            toast.success(
                creatingNewEntity
                    ? t`Successfully created product variant`
                    : t`Successfully updated product variant`,
            );
            pricesSaved.current = false;
            setSavedRevision(revision => revision + 1);
            resetForm();
            if (creatingNewEntity) {
                navigate({
                    to: `../${(data as any)?.[0]?.id}`,
                    from: Route.id,
                    // The new variant opens in the Store it was created in
                    search: storeSearch ?? {},
                });
            }
        },
        onError: err => {
            toast.error(
                creatingNewEntity
                    ? t`Failed to create product variant`
                    : pricesSaved.current
                      ? t`Prices saved. Other variant changes are unsaved.`
                      : t`Failed to update product variant`,
                {
                    description: err instanceof Error ? err.message : t`Unknown error`,
                },
            );
        },
    });
    const [showPriceLists, setShowPriceLists] = useState(false);
    // A variant is owned by its Product. Others may set its per-Store values: prices and stock.
    const { isReadOnly: baseReadOnly, owner } = useEditableBaseData(entity?.product.owner, [
        'UpdateCatalog',
        'UpdateProduct',
    ]);

    const isReadOnly = baseReadOnly || (!creatingNewEntity && !canUpdateVariant);

    useEffect(() => {
        originalStockLevelsRef.current = entity?.stockLevels.map(stockLevel => ({
            stockLocationId: stockLevel.stockLocation.id,
            stockOnHand: stockLevel.stockOnHand,
            trackInventory: stockLevel.trackInventory,
        }));
    }, [entity]);

    const availableCurrencies = useMemo(() => {
        const codes = markets.map(m => m.currencyCode);
        if (market?.currencyCode && !codes.includes(market.currencyCode)) {
            codes.push(market.currencyCode);
        }
        return Array.from(new Set(codes));
    }, [markets, market?.currencyCode]);
    const defaultLanguageCode = useDefaultLanguageCode();
    const defaultCurrencyCode = market?.currencyCode ?? store?.defaultMarket?.currencyCode;
    const [
        prices,
        taxCategoryId,
        stockLevels,
        trackInventory,
        useGlobalOutOfStockThreshold,
        outOfStockThreshold,
    ] = form.watch([
        'prices',
        'taxCategoryId',
        'stockLevels',
        'trackInventory',
        'useGlobalOutOfStockThreshold',
        'outOfStockThreshold',
    ]);

    const priceEditor = useVariantPriceEditor(
        creatingNewEntity ? undefined : params.id,
        entity?.product.owner,
        {
            prices: entity?.prices,
            taxCategoryId,
        },
    );
    const pricesRevision = usePricesRevision(priceEditor.context.entries);
    const optionGroups = entity?.product.optionGroups ?? [];

    // Seed the per-group free-text values from the variant's currently assigned options
    // whenever the entity (re)loads. This happens during render, not in an effect, so the
    // first paint shows the options and not empty, invalid inputs.
    const [seededEntity, setSeededEntity] = useState<typeof entity>(undefined);
    if (entity && entity !== seededEntity) {
        setSeededEntity(entity);
        const initial: Record<string, string> = {};
        for (const group of entity.product.optionGroups) {
            initial[group.id] = entity.options.find(o => o.group.id === group.id)?.name ?? '';
        }
        setOptionTextByGroup(initial);
    }

    // Resolves a group's free text to an existing option, a to-be-created new option, or empty.
    const resolveGroupOption = (
        group: (typeof optionGroups)[number],
        text: string,
    ): { kind: 'existing'; id: string } | { kind: 'new'; name: string } | { kind: 'empty' } => {
        const trimmed = text.trim();
        if (!trimmed) {
            return { kind: 'empty' };
        }
        // Text that still reads as the option the variant already holds means that option,
        // never a different option that happens to share the name.
        const held = entity?.options.find(o => o.group.id === group.id);
        if (held && held.name.trim().toLowerCase() === trimmed.toLowerCase()) {
            return { kind: 'existing', id: held.id };
        }
        const match = group.options.find(o => o.name.trim().toLowerCase() === trimmed.toLowerCase());
        return match ? { kind: 'existing', id: match.id } : { kind: 'new', name: trimmed };
    };

    // Records a group's free text, the page's only record of the pending selection. Only the
    // save path writes the form's `optionIds`, and only once its guards pass. The update
    // mutation sends every field whose value differs from the loaded variant, so an id written
    // here would reach the server even when those guards found nothing to change.
    const setGroupText = (group: (typeof optionGroups)[number], text: string) => {
        setOptionTextByGroup(prev => ({ ...prev, [group.id]: text }));
    };

    const anyOptionEmpty = optionGroups.some(group => !(optionTextByGroup[group.id] ?? '').trim());
    // Compares resolved ids, not text, so retyping the held option in another case is not an edit.
    const optionsDirty = optionGroups.some(group => {
        const held = entity?.options.find(o => o.group.id === group.id);
        const resolution = resolveGroupOption(group, optionTextByGroup[group.id] ?? '');
        if (resolution.kind === 'empty') return !!held;
        return resolution.kind === 'new' || resolution.id !== held?.id;
    });

    // A typed value that matches no existing option would create a new one on save, which
    // requires create permissions. Without them the save is blocked with a clear message.
    const hasPendingNewOption = optionGroups.some(
        group => resolveGroupOption(group, optionTextByGroup[group.id] ?? '').kind === 'new',
    );
    const optionCreatePermissionError =
        hasPendingNewOption && !canCreateOptions
            ? t`You do not have permission to create new options. Choose an existing option.`
            : null;

    const createProductOptionMutation = useMutation({
        mutationFn: scopedApi.mutate(createProductOptionDocument),
    });

    const createOption = async (group: (typeof optionGroups)[number], name: string) => {
        try {
            // Generate the option code with the server's canonical, uniqueness-checked
            // normalization instead of an ad-hoc slug that ignores punctuation/accents.
            const slugResult = await scopedApi.query(productOptionSlugForEntityDocument, {
                input: { entityName: 'ProductOption', fieldName: 'code', inputValue: name },
            });
            const result = await createProductOptionMutation.mutateAsync({
                input: {
                    productOptionGroupId: group.id,
                    code: slugResult.slugForEntity,
                    translations: [{ languageCode: defaultLanguageCode, name }],
                },
            });
            return result?.createProductOption ?? null;
        } catch (err) {
            toast.error(
                pricesSaved.current
                    ? t`Prices saved. Failed to create an option in group "${group.name}". Other variant changes are unsaved.`
                    : t`Failed to create option in group "${group.name}"`,
                {
                    description: err instanceof Error ? err.message : t`Unknown error`,
                },
            );
            return null;
        }
    };

    // Validate the selected combination against sibling variants client-side, excluding
    // the variant being edited so it never conflicts with itself. A new (not-yet-created)
    // option value is unique by definition, so conflicts only matter once every group
    // resolves to an existing option.
    const siblingVariants = useMemo(
        () =>
            (entity?.product.variants ?? []).map(variant => ({
                id: variant.id,
                name: variant.name,
                sku: variant.sku,
                optionIds: variant.options.map(o => o.id),
            })),
        [entity?.product.variants],
    );

    useEffect(() => {
        if (!entity) {
            return;
        }
        // Only an edit to the options can create a conflict.
        if (!optionsDirty) {
            setDuplicateOptionsError(null);
            return;
        }
        const resolutions = entity.product.optionGroups.map(group =>
            resolveGroupOption(group, optionTextByGroup[group.id] ?? ''),
        );
        const allExisting = resolutions.length > 0 && resolutions.every(r => r.kind === 'existing');
        if (!allExisting) {
            setDuplicateOptionsError(null);
            return;
        }
        const ids = resolutions.map(r => (r as { kind: 'existing'; id: string }).id);
        const conflict = findConflictingVariant(ids, siblingVariants, entity.id);
        setDuplicateOptionsError(
            conflict
                ? t`A variant with these options already exists: ${conflict.name} (${conflict.sku})`
                : null,
        );
    }, [optionTextByGroup, optionsDirty, siblingVariants, entity, t]);

    const { isDirty, isValid } = form.formState;
    const variantDirty = isDirty || optionsDirty;
    const canSubmit =
        (variantDirty || priceEditor.isDirty) &&
        isValid &&
        priceEditor.valid &&
        (!variantDirty || canUpdateVariant) &&
        !(optionsDirty && anyOptionEmpty) &&
        !duplicateOptionsError &&
        !optionCreatePermissionError &&
        !isPending &&
        !isSavingOptions &&
        !priceEditor.saving;

    // Single save path shared by the Update button and the form's native submit (Enter),
    // so Enter can never persist a state the Update button would refuse. Resolves each
    // option group to an id (creating any new options) after guarding against empty and
    // duplicate combinations.
    const saveVariant = async (event: React.SubmitEvent<HTMLFormElement>) => {
        event.preventDefault();
        // Creating a new variant has no options block to resolve; submit directly.
        if (creatingNewEntity) {
            submitHandler(event);
            return;
        }
        if (!entity || entity.id !== params.id || !canSubmit) {
            return;
        }
        if (saving.current) {
            return;
        }
        const resolutions = optionsDirty
            ? optionGroups.map(group => ({
                  group,
                  resolution: resolveGroupOption(group, optionTextByGroup[group.id] ?? ''),
              }))
            : [];
        // Enforce the same guards as the disabled Update button. Recomputed here (not read
        // from state) so a submit fired before the validation effect settles is still safe.
        if (resolutions.some(r => r.resolution.kind === 'empty')) {
            return;
        }
        // Creating a new option requires create permissions.
        if (!canCreateOptions && resolutions.some(r => r.resolution.kind === 'new')) {
            return;
        }
        const allExisting =
            resolutions.length > 0 && resolutions.every(r => r.resolution.kind === 'existing');
        if (allExisting) {
            const ids = resolutions.map(r => (r.resolution as { kind: 'existing'; id: string }).id);
            if (findConflictingVariant(ids, siblingVariants, entity.id)) {
                return;
            }
        }
        // No option was edited. Submit the held options, so that an unrelated edit, such as
        // a price change, cannot reassign them. A failed earlier save can leave other ids in
        // the form.
        const saveFields = () => {
            form.setValue(
                'optionIds',
                entity.options.map(option => option.id),
            );
            return submitHandler(event);
        };
        const saveWithOptions = async () => {
            setIsSavingOptions(true);
            try {
                const finalOptionIds: string[] = [];
                for (const { group, resolution } of resolutions) {
                    if (resolution.kind === 'existing') {
                        finalOptionIds.push(resolution.id);
                    } else if (resolution.kind === 'new') {
                        const created = await createOption(group, resolution.name);
                        if (!created) {
                            return;
                        }
                        finalOptionIds.push(created.id);
                    }
                }
                form.setValue('optionIds', finalOptionIds, { shouldDirty: true, shouldValidate: true });
                await submitHandler(event);
            } finally {
                setIsSavingOptions(false);
            }
        };
        saving.current = true;
        try {
            await savePricesThenVariant({
                prices: priceEditor,
                variantDirty,
                validate: () => form.trigger(),
                pricesSaved,
                onPricesSaved: () => {
                    toast.success(t`Successfully updated product variant`);
                    void refreshEntity();
                },
                saveVariant: optionsDirty ? saveWithOptions : saveFields,
            });
        } finally {
            saving.current = false;
        }
    };

    const effectiveStock = resolveEffectiveStockSettings({
        trackInventory: (trackInventory ?? 'INHERIT') as 'INHERIT' | 'TRUE' | 'FALSE',
        useGlobalOutOfStockThreshold: useGlobalOutOfStockThreshold ?? false,
        outOfStockThreshold,
        storeTrackInventory: store?.trackInventory,
        storeOutOfStockThreshold: store?.outOfStockThreshold,
    });

    // Until the scope's Store loads, an inherited value shows as a skeleton in its place,
    // not as a shorter label that then grows.
    const withPendingStoreValue = (label: string) =>
        isScopeLoading ? (
            <>
                {label} <Skeleton className="inline-block h-[0.8lh] w-24 align-middle" aria-hidden="true" />
                <span className="sr-only">{t`Loading…`}</span>
            </>
        ) : (
            label
        );

    const inheritTrackInventoryLabel =
        effectiveStock.inheritedTrackInventory === undefined
            ? withPendingStoreValue(t`Inherit from Store`)
            : effectiveStock.inheritedTrackInventory
              ? t`Inherit from Store (Track)`
              : t`Inherit from Store (Do not track)`;

    // A stock level set to "inherit" takes the variant's setting, which may itself come from the
    // Store.
    const inheritStockLevelLabel =
        effectiveStock.effectiveTrackInventory === undefined
            ? withPendingStoreValue(t`Inherit from variant`)
            : effectiveStock.effectiveTrackInventory
              ? t`Inherit from variant (Track)`
              : t`Inherit from variant (Do not track)`;

    // Until the scope's Store loads, the inherited threshold is unknown: the label shows a
    // skeleton in its place, as the tracking select does.
    const storeOutOfStockThreshold = store?.outOfStockThreshold;
    const storeThresholdLabel =
        storeOutOfStockThreshold == null
            ? withPendingStoreValue(t`Store default`)
            : t`Store default (${storeOutOfStockThreshold})`;

    const pricesIncludeTax = market?.pricesIncludeTax ?? store?.defaultMarket?.pricesIncludeTax;
    // The variant's prices are the base prices of the scope, one per currency: the Store's base
    // lists in a Store scope, the global default lists in a global one.
    const basePriceLabel = isGlobal ? <Trans>Default price</Trans> : <Trans>Base price</Trans>;

    const taxCategoryField = (
        <FormFieldWrapper
            control={form.control}
            name="taxCategoryId"
            label={<Trans>Tax category</Trans>}
            render={({ field }) => (
                <fieldset disabled={isReadOnly} className="contents">
                    <TaxCategorySelector value={field.value} onChange={field.onChange} />
                </fieldset>
            )}
        />
    );

    // Filter out deleted prices for display
    const activePrices = prices?.filter(p => !p.delete) ?? [];

    // Get currencies that are currently active (not deleted)
    const usedCurrencies = activePrices.map(p => p.currencyCode);
    const unusedCurrencies = availableCurrencies.filter(c => !usedCurrencies.includes(c));

    // Get used stock location IDs
    const stockLocations = stockLocationsData?.stockLocations.items ?? [];
    const usedStockLocationIds = stockLevels?.map(sl => sl.stockLocationId) ?? [];
    const hasUnusedStockLocations = stockLocations.some(sl => !usedStockLocationIds.includes(sl.id));

    const handleAddCurrency = (currencyCode: string) => {
        const currentPrices = form.getValues('prices') || [];

        // Check if this currency already exists (including deleted ones)
        const existingPriceIndex = currentPrices.findIndex(p => p.currencyCode === currencyCode);

        if (existingPriceIndex !== -1) {
            // Currency exists, mark it as not deleted
            const updatedPrices = [...currentPrices];
            updatedPrices[existingPriceIndex] = {
                ...updatedPrices[existingPriceIndex],
                delete: false,
            };
            form.setValue('prices', updatedPrices, {
                shouldDirty: true,
                shouldValidate: true,
            });
        } else {
            // Add new currency
            const newPrice = {
                currencyCode,
                price: 0,
                delete: false,
                customFields: {},
            } as PriceInput;
            form.setValue('prices', [...currentPrices, newPrice], {
                shouldDirty: true,
                shouldValidate: true,
            });
        }
    };

    const handleRemoveCurrency = (indexToRemove: number) => {
        const currentPrices = form.getValues('prices') || [];
        const updatedPrices = [...currentPrices];
        updatedPrices[indexToRemove] = {
            ...updatedPrices[indexToRemove],
            delete: true,
        };
        form.setValue('prices', updatedPrices, {
            shouldDirty: true,
            shouldValidate: true,
        });
    };

    const handleAddStockLocation = (stockLocationId: string, stockLocationName: string) => {
        const currentStockLevels = form.getValues('stockLevels') || [];
        const newStockLevel = {
            stockLocationId,
            stockOnHand: 0,
            trackInventory: 'INHERIT' as const,
        };
        form.setValue('stockLevels', [...currentStockLevels, newStockLevel], {
            shouldDirty: true,
            shouldValidate: true,
        });
    };

    return (
        <Page pageId={pageId} form={form} submitHandler={saveVariant} entity={entity}>
            <PageTitle>
                {creatingNewEntity ? <Trans>New product variant</Trans> : (entity?.name ?? '')}
            </PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="store-picker" showOnMobile>
                    <ScopeStorePicker />
                </ActionBarItem>
                <ActionBarItem
                    itemId="save-button"
                    requiresPermission={
                        creatingNewEntity
                            ? ['UpdateProduct', 'UpdateCatalog']
                            : ['UpdateProduct', 'UpdateCatalog', 'UpdatePriceList']
                    }
                >
                    <div className="flex items-center gap-4">
                        <Controller
                            control={form.control}
                            name="enabled"
                            render={({ field }) => (
                                <div className="flex items-center gap-2" data-testid="variant-enabled-switch">
                                    <Label htmlFor="variant-enabled-switch-input">
                                        <Trans>Enabled</Trans>
                                    </Label>
                                    <Tooltip>
                                        <TooltipTrigger
                                            render={
                                                <Switch
                                                    id="variant-enabled-switch-input"
                                                    disabled={isReadOnly}
                                                    checked={field.value ?? false}
                                                    onCheckedChange={field.onChange}
                                                />
                                            }
                                        />
                                        <TooltipContent>
                                            {t`When enabled, this variant is available in every Store where it is listed`}
                                        </TooltipContent>
                                    </Tooltip>
                                </div>
                            )}
                        />
                        <Button type="submit" disabled={!canSubmit}>
                            {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                        </Button>
                    </div>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                {entity && optionGroups.length > 0 && (
                    <PageBlock column="side" blockId="options" title={<Trans>Options</Trans>}>
                        <div className="space-y-3">
                            {optionGroups.map(group => (
                                <VariantOptionSelect
                                    key={group.id}
                                    group={group}
                                    value={optionTextByGroup[group.id] ?? ''}
                                    onValueChange={value => setGroupText(group, value)}
                                    onSelectOption={optionId => {
                                        const option = group.options.find(o => o.id === optionId);
                                        if (option) {
                                            setGroupText(group, option.name);
                                        }
                                    }}
                                    disabled={isReadOnly}
                                    invalid={
                                        !(optionTextByGroup[group.id] ?? '').trim() ||
                                        (!canCreateOptions &&
                                            resolveGroupOption(group, optionTextByGroup[group.id] ?? '')
                                                .kind === 'new')
                                    }
                                />
                            ))}
                            {duplicateOptionsError && <FieldError>{duplicateOptionsError}</FieldError>}
                            {optionCreatePermissionError && (
                                <FieldError>{optionCreatePermissionError}</FieldError>
                            )}
                            <Link
                                to={`/products/${entity.product.id}/variants`}
                                search={storeSearch ?? {}}
                                className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
                            >
                                <Settings2 className="h-3.5 w-3.5" />
                                <Trans>Manage option groups</Trans>
                            </Link>
                        </div>
                    </PageBlock>
                )}
                <PageBlock column="main" blockId="main-form">
                    {isReadOnly && <BaseDataOwnerNotice owner={owner} />}
                    <DetailFormGrid>
                        <TranslatableFormFieldWrapper
                            control={form.control}
                            name="name"
                            label={<Trans>Variant name</Trans>}
                            render={({ field }) => <Input {...field} disabled={isReadOnly} />}
                        />

                        <FormFieldWrapper
                            control={form.control}
                            name="sku"
                            label={<Trans>SKU</Trans>}
                            render={({ field }) => <Input {...field} disabled={isReadOnly} />}
                        />
                    </DetailFormGrid>
                    <MainFormAssetsField
                        assets={entity?.assets}
                        featuredAsset={entity?.featuredAsset}
                        form={form}
                        updatePermissions={!isReadOnly}
                    />
                </PageBlock>
                <CustomFieldsPageBlock
                    column="main"
                    entityType="ProductVariant"
                    control={form.control}
                    baseDataReadOnly={isReadOnly}
                />

                <PageBlock column="main" blockId="price-and-tax" title={<Trans>Price and tax</Trans>}>
                    <PageAnchor id={VARIANT_PRICES_ANCHOR} />
                    {creatingNewEntity ? (
                        <div>
                            {activePrices.map((price, displayIndex) => {
                                // Find the actual index in the full prices array
                                const actualIndex = prices?.indexOf(price) ?? displayIndex;
                                const priceName = `prices.${actualIndex}.price` as const;
                                return (
                                    <div key={price.currencyCode}>
                                        <DetailFormGrid>
                                            <FormFieldWrapper
                                                control={form.control}
                                                name={priceName}
                                                label={
                                                    <>
                                                        {basePriceLabel}{' '}
                                                        <span className="uppercase text-muted-foreground">
                                                            {price.currencyCode}
                                                        </span>
                                                    </>
                                                }
                                                description={
                                                    <VariantPriceDetail
                                                        priceIncludesTax={pricesIncludeTax}
                                                        price={price.price}
                                                        currencyCode={
                                                            price.currencyCode ?? defaultCurrencyCode
                                                        }
                                                        taxCategoryId={taxCategoryId}
                                                    />
                                                }
                                                renderFormControl={false}
                                                render={({ field }) => (
                                                    <div className="flex items-center gap-1">
                                                        <div className="min-w-0 flex-1">
                                                            {/* The id links the input to the label, as FormFieldWrapper does for a bare control. */}
                                                            {applyControlProps(
                                                                <MoneyInput
                                                                    {...field}
                                                                    currency={price.currencyCode}
                                                                    suffix={
                                                                        pricesIncludeTax == null
                                                                            ? t`Tax basis unknown`
                                                                            : pricesIncludeTax
                                                                              ? t`incl. tax`
                                                                              : t`excl. tax`
                                                                    }
                                                                />,
                                                                { id: `field-${priceName}` },
                                                            )}
                                                        </div>
                                                        {activePrices.length > 1 && (
                                                            <Button
                                                                type="button"
                                                                variant="ghost"
                                                                size="icon"
                                                                onClick={() =>
                                                                    handleRemoveCurrency(actualIndex)
                                                                }
                                                                aria-label={t`Remove ${price.currencyCode} price`}
                                                            >
                                                                <Trash />
                                                            </Button>
                                                        )}
                                                    </div>
                                                )}
                                            />
                                            {/* The tax category is per variant, so it shows once, beside the first price. */}
                                            {displayIndex === 0 && taxCategoryField}
                                        </DetailFormGrid>
                                        {/* Custom fields for ProductVariantPrice */}
                                        <CustomFieldsForm
                                            entityType="ProductVariantPrice"
                                            control={form.control}
                                            formPathPrefix={`prices.${actualIndex}`}
                                        />
                                    </div>
                                );
                            })}
                            {activePrices.length === 0 && <DetailFormGrid>{taxCategoryField}</DetailFormGrid>}
                            {unusedCurrencies.length ? (
                                <AddCurrencyDropdown
                                    onCurrencySelect={handleAddCurrency}
                                    unusedCurrencies={unusedCurrencies}
                                />
                            ) : null}
                        </div>
                    ) : (
                        <div className="grid items-start gap-6 @lg:grid-cols-2">
                            {!form.formState.isDirty && priceEditor.isDirty && (
                                <NavigationConfirmation form={priceEditor.form} />
                            )}
                            {showPriceLists && <VariantPriceLists editor={priceEditor} />}
                            {taxCategoryField}
                        </div>
                    )}
                </PageBlock>
                {entity && (
                    <VariantPriceListsAnchor
                        column="main"
                        blockId="variant-price-lists"
                        onVisibilityChange={setShowPriceLists}
                    />
                )}
                <PageBlock column="main" blockId="stock" title={<Trans>Stock</Trans>}>
                    <PageAnchor id={VARIANT_STOCK_ANCHOR} />
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="trackInventory"
                            label={<Trans>Track inventory</Trans>}
                            renderFormControl={false}
                            render={({ field }) => (
                                <Select
                                    items={{
                                        INHERIT: inheritTrackInventoryLabel,
                                        TRUE: t`Track`,
                                        FALSE: t`Do not track`,
                                    }}
                                    onValueChange={val => {
                                        if (val) {
                                            field.onChange(val);
                                        }
                                    }}
                                    value={field.value}
                                    disabled={isReadOnly}
                                >
                                    <SelectTrigger id="field-trackInventory">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="INHERIT">{inheritTrackInventoryLabel}</SelectItem>
                                        <SelectItem value="TRUE">
                                            <Trans>Track</Trans>
                                        </SelectItem>
                                        <SelectItem value="FALSE">
                                            <Trans>Do not track</Trans>
                                        </SelectItem>
                                    </SelectContent>
                                </Select>
                            )}
                        />
                        {/* One field for the threshold: the select chooses the Store's value or the
                            variant's own (useGlobalOutOfStockThreshold), and "Custom" shows the
                            variant's own value (outOfStockThreshold) beside it. */}
                        <FormFieldWrapper
                            control={form.control}
                            name="useGlobalOutOfStockThreshold"
                            label={<Trans>Out-of-stock threshold</Trans>}
                            description={<Trans>Negative values allow backorders.</Trans>}
                            renderFormControl={false}
                            render={({ field }) => (
                                <div className="flex gap-2">
                                    <Select
                                        items={{
                                            STORE: storeThresholdLabel,
                                            CUSTOM: t`Custom`,
                                        }}
                                        onValueChange={val => {
                                            if (val) {
                                                field.onChange(val === 'STORE');
                                            }
                                        }}
                                        value={field.value ? 'STORE' : 'CUSTOM'}
                                        disabled={isReadOnly}
                                    >
                                        <SelectTrigger
                                            id="field-useGlobalOutOfStockThreshold"
                                            className="min-w-0 flex-1"
                                        >
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="STORE">{storeThresholdLabel}</SelectItem>
                                            <SelectItem value="CUSTOM">
                                                <Trans>Custom</Trans>
                                            </SelectItem>
                                        </SelectContent>
                                    </Select>
                                    {!field.value && (
                                        <div className="w-28 shrink-0">
                                            <FormFieldWrapper
                                                control={form.control}
                                                name="outOfStockThreshold"
                                                render={({ field: thresholdField }) => (
                                                    <Input
                                                        type="number"
                                                        aria-label={t`Custom out-of-stock threshold`}
                                                        disabled={isReadOnly}
                                                        name={thresholdField.name}
                                                        ref={thresholdField.ref}
                                                        onBlur={thresholdField.onBlur}
                                                        value={thresholdField.value ?? ''}
                                                        onChange={e =>
                                                            thresholdField.onChange(
                                                                Number.isNaN(e.target.valueAsNumber)
                                                                    ? null
                                                                    : e.target.valueAsNumber,
                                                            )
                                                        }
                                                    />
                                                )}
                                            />
                                        </div>
                                    )}
                                </div>
                            )}
                        />
                    </DetailFormGrid>
                    {stockLevels?.length || hasUnusedStockLocations ? (
                        <>
                            <Separator className="my-6" />
                            <div className="mb-2 flex min-h-7 items-center justify-between gap-2">
                                <h3 className="text-style-card-title">
                                    <Trans>Stock by location</Trans>
                                </h3>
                                <AddStockLocationDropdown
                                    availableStockLocations={stockLocations}
                                    usedStockLocationIds={usedStockLocationIds}
                                    onStockLocationSelect={handleAddStockLocation}
                                />
                            </div>
                            {stockLevels?.length ? (
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>
                                                <Trans>Location</Trans>
                                            </TableHead>
                                            <TableHead className="w-28 text-end">
                                                <Trans>On hand</Trans>
                                            </TableHead>
                                            <TableHead className="w-24 text-end">
                                                <Trans>Allocated</Trans>
                                            </TableHead>
                                            <TableHead className="w-24 text-end">
                                                <Trans>Saleable</Trans>
                                            </TableHead>
                                            <TableHead>
                                                <Trans>Tracking</Trans>
                                            </TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {stockLevels.map((stockLevel, index) => {
                                            const savedStockLevel = entity?.stockLevels.find(
                                                sl => sl.stockLocation.id === stockLevel.stockLocationId,
                                            );
                                            const stockAllocated = savedStockLevel?.stockAllocated ?? 0;
                                            // The saved row carries its location name, so the column does not
                                            // change width when the stock locations load. A row added on this
                                            // page is not saved yet and takes the name from that list.
                                            const stockLocationName =
                                                savedStockLevel?.stockLocation.name ??
                                                stockLocations.find(
                                                    sl => sl.id === stockLevel.stockLocationId,
                                                )?.name ??
                                                '';
                                            const tracked =
                                                (stockLevel.trackInventory ?? 'INHERIT') === 'INHERIT'
                                                    ? effectiveStock.effectiveTrackInventory
                                                    : stockLevel.trackInventory === 'TRUE';
                                            const saleable = getSaleableStock({
                                                stockOnHand: stockLevel.stockOnHand,
                                                stockAllocated,
                                                threshold: effectiveStock.effectiveThreshold,
                                                tracked,
                                            });
                                            return (
                                                <TableRow key={stockLevel.stockLocationId}>
                                                    <TableCell className="font-medium">
                                                        {stockLocationName}
                                                    </TableCell>
                                                    <TableCell>
                                                        <FormFieldWrapper
                                                            control={form.control}
                                                            name={`stockLevels.${index}.stockOnHand`}
                                                            render={({ field }) => (
                                                                <Input
                                                                    type="number"
                                                                    className="text-end tabular-nums"
                                                                    aria-label={t`On hand at ${stockLocationName}`}
                                                                    name={field.name}
                                                                    ref={field.ref}
                                                                    onBlur={field.onBlur}
                                                                    value={field.value ?? ''}
                                                                    onChange={e =>
                                                                        field.onChange(
                                                                            Number.isNaN(
                                                                                e.target.valueAsNumber,
                                                                            )
                                                                                ? null
                                                                                : e.target.valueAsNumber,
                                                                        )
                                                                    }
                                                                />
                                                            )}
                                                        />
                                                    </TableCell>
                                                    <TableCell className="text-end tabular-nums">
                                                        {stockAllocated}
                                                    </TableCell>
                                                    <TableCell className="text-end tabular-nums">
                                                        {/* Without a Store in scope, an inherited setting stays unknown: it shows as not known, not as loading. */}
                                                        {saleable === undefined && isScopeLoading ? (
                                                            <>
                                                                <Skeleton
                                                                    className="ms-auto h-[0.8lh] w-8"
                                                                    aria-hidden="true"
                                                                />
                                                                <span className="sr-only">{t`Loading…`}</span>
                                                            </>
                                                        ) : saleable === undefined ? (
                                                            <>
                                                                <span aria-hidden="true">—</span>
                                                                <span className="sr-only">{t`Unknown`}</span>
                                                            </>
                                                        ) : saleable === null ? (
                                                            <>
                                                                <span aria-hidden="true">—</span>
                                                                <span className="sr-only">{t`Not tracked`}</span>
                                                            </>
                                                        ) : (
                                                            saleable
                                                        )}
                                                    </TableCell>
                                                    <TableCell>
                                                        <FormFieldWrapper
                                                            control={form.control}
                                                            name={`stockLevels.${index}.trackInventory`}
                                                            renderFormControl={false}
                                                            render={({ field }) => (
                                                                // A fixed width, so the columns do not move when the inherited value
                                                                // loads. The wrapper keeps the Field from stretching the select.
                                                                <div>
                                                                    <Select
                                                                        items={{
                                                                            INHERIT: inheritStockLevelLabel,
                                                                            TRUE: t`Track`,
                                                                            FALSE: t`Do not track`,
                                                                        }}
                                                                        onValueChange={val => {
                                                                            if (val) {
                                                                                field.onChange(val);
                                                                            }
                                                                        }}
                                                                        value={field.value ?? 'INHERIT'}
                                                                    >
                                                                        <SelectTrigger
                                                                            className="w-56"
                                                                            aria-label={t`Tracking at ${stockLocationName}`}
                                                                        >
                                                                            <SelectValue />
                                                                        </SelectTrigger>
                                                                        <SelectContent>
                                                                            <SelectItem value="INHERIT">
                                                                                {inheritStockLevelLabel}
                                                                            </SelectItem>
                                                                            <SelectItem value="TRUE">
                                                                                <Trans>Track</Trans>
                                                                            </SelectItem>
                                                                            <SelectItem value="FALSE">
                                                                                <Trans>Do not track</Trans>
                                                                            </SelectItem>
                                                                        </SelectContent>
                                                                    </Select>
                                                                </div>
                                                            )}
                                                        />
                                                    </TableCell>
                                                </TableRow>
                                            );
                                        })}
                                    </TableBody>
                                </Table>
                            ) : null}
                        </>
                    ) : null}
                    <DetailFormGrid>
                        <Field>
                            <FieldLabel>
                                <Trans>Reserved</Trans>
                            </FieldLabel>
                            <div className="text-sm pt-1.5">{entity?.stockReserved ?? 0}</div>
                            <FieldDescription>
                                <Trans>
                                    Units which carts and other holds reserve until they expire, at no
                                    particular stock location.
                                </Trans>
                            </FieldDescription>
                        </Field>
                    </DetailFormGrid>
                </PageBlock>
                {entity && (
                    <PageBlock column="main" blockId="variant-stores" title={<Trans>Stores</Trans>}>
                        <PageAnchor id={VARIANT_STORES_ANCHOR} />
                        <ProductVariantStoreListingsBlock
                            productVariantId={entity.id}
                            isSellerOwned={entity.product.owner?.kind === 'SELLER'}
                        />
                    </PageBlock>
                )}

                {entity && (
                    <PageBlock
                        column="main"
                        blockId="variant-availability"
                        title={<Trans>Availability</Trans>}
                        description={
                            <Trans>
                                Whether a guest can buy this variant in each Market, and what to fix.
                            </Trans>
                        }
                    >
                        <VariantAvailability
                            variantId={entity.id}
                            productId={entity.product.id}
                            revision={[savedRevision, pricesRevision]}
                            unsaved={variantDirty || priceEditor.isDirty}
                            purchasable={entity.purchasable}
                        />
                    </PageBlock>
                )}
                <PageBlock column="side" blockId="facet-values" title={<Trans>Facet values</Trans>}>
                    <FormFieldWrapper
                        control={form.control}
                        name="facetValueIds"
                        render={({ field }) => (
                            <AssignedFacetValues
                                facetValues={entity?.facetValues ?? []}
                                canUpdate={!isReadOnly}
                                {...field}
                            />
                        )}
                    />
                </PageBlock>

                <AssetsBlockAnchor column="side" blockId="assets" />
            </PageLayout>
        </Page>
    );
}

// Where a fix link on the availability card lands. It clears the sticky action bar.
function PageAnchor({ id }: Readonly<{ id: string }>) {
    return <div id={id} className="scroll-mt-28" />;
}
