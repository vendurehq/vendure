import { MoneyInput } from '@/vdb/components/data-input/money-input.js';
import { DetailPageSkeleton } from '@/vdb/components/layout/route-pending.js';
import { applyControlProps } from '@/vdb/components/shared/apply-control-props.js';
import { AssignedFacetValues } from '@/vdb/components/shared/assigned-facet-values.js';
import { BaseDataOwnerNotice } from '@/vdb/components/shared/base-data-owner-notice.js';
import { CustomFieldsForm } from '@/vdb/components/shared/custom-fields-form.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { NavigationConfirmation } from '@/vdb/components/shared/navigation-confirmation.js';
import { TaxCategorySelector } from '@/vdb/components/shared/tax-category-selector.js';
import { TranslatableFormFieldWrapper } from '@/vdb/components/shared/translatable-form-field.js';
import { Button } from '@/vdb/components/ui/button.js';
import { FieldError } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
import { Switch } from '@/vdb/components/ui/switch.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/vdb/components/ui/tabs.js';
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
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { useDefaultLanguageCode } from '@/vdb/hooks/use-default-language-code.js';
import { useEditableBaseData } from '@/vdb/hooks/use-editable-base-data.js';
import { useMarketPicker } from '@/vdb/hooks/use-market-picker.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { useProductVariantStoreListings } from '@/vdb/hooks/use-store-listings.js';
import { readStoredScope } from '@/vdb/utils/scope.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { VariablesOf } from 'gql.tada';
import { ArrowUpRight, Settings2, Trash } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import { AssetsBlockAnchor, MainFormAssetsField } from '../../../common/main-form-assets.js';
import { priceEditorLink } from '../../../common/prices/price-editor-search.js';
import { useCanEditInPriceEditor } from '../../../common/prices/use-can-edit-in-price-editor.js';
import { useVariantPriceEditor } from '../../../common/prices/use-variant-price-editor.js';
import {
    useVariantPricesSettled,
    VARIANT_STORES_PAGE_SIZE,
} from '../../../common/prices/use-variant-price-lists.js';
import { useSetStoreSearch } from '../../../common/store-search-scope.js';
import {
    getLocationStoreSearch,
    getStoreSearchScope,
    storeSearchRouteOptions,
    validateStoreSearch,
} from '../../../common/store-search.js';

import { AddCurrencyDropdown } from './components/add-currency-dropdown.js';
import { BuyerPreview } from './components/buyer-preview.js';
import { ShownStoresNote } from './components/show-all-stores.js';
import { StoreCustomFields, useStoreScopedCustomFields } from './components/store-custom-fields.js';
import { usePricesRevision } from './components/use-prices-revision.js';
import { useStoreFieldDrafts } from './components/use-store-field-drafts.js';
import { useAvailabilityRechecks, useVariantAvailability } from './components/use-variant-availability.js';
import { useVariantPriceGroups } from './components/use-variant-price-groups.js';
import {
    OnlyStoreProblems,
    VARIANT_PRICES_ANCHOR,
    VARIANT_STOCK_ANCHOR,
    VARIANT_STORES_ANCHOR,
} from './components/variant-availability.js';
import { VariantOptionSelect } from './components/variant-option-select.js';
import { VariantPriceDetail } from './components/variant-price-detail.js';
import { VariantPriceLists, VariantPriceListsAnchor } from './components/variant-price-lists.js';
import { VariantStock } from './components/variant-stock.js';
import { VariantStores } from './components/variant-stores.js';
import {
    createProductOptionDocument,
    createProductVariantDocument,
    productOptionSlugForEntityDocument,
    productVariantDetailDocument,
    updateProductVariantDocument,
} from './product-variants.graphql.js';
import { findConflictingVariant } from './utils/combination-validation.js';
import { getChangedStockLevels, StockLevelInput } from './utils/stock-levels.js';
import { hasSeveralStores } from './utils/store-rows.js';
import { getVariantPageScope } from './utils/variant-page-scope.js';
import { savePricesThenVariant } from './utils/variant-price-save.js';
import { getFirstStoreIds, getMarketProblems } from './utils/variant-stores.js';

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
        {
            column: 'side',
            blockId: 'availability',
            content: 'list',
            rows: 3,
            title: true,
            severalStores: true,
        },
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
    // The Store of a link, such as from a list or an order of that Store
    ...storeSearchRouteOptions,
    loader: detailPageRouteLoader({
        pageId,
        localScope: (location, scopes) =>
            getVariantPageScope(validateStoreSearch(location.search).store, readStoredScope(), scopes),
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
 * The variant page shows the variant in all Stores the administrator can read, side by side. An
 * administrator without access to every Store works in one: that of the `store` search param of a
 * link, or the Dashboard's. A new variant belongs to one Store, so it is created in that one too.
 */
function ProductVariantDetailRoute() {
    const { id } = Route.useParams();
    const { store } = Route.useSearch();
    const { scope } = useScope();
    const { scopes } = useAuth();
    const onScopeChange = useSetStoreSearch();
    return (
        <LocalScopeProvider
            scope={
                id === NEW_ENTITY_PATH
                    ? getStoreSearchScope(store)
                    : getVariantPageScope(store, scope, scopes)
            }
            onScopeChange={onScopeChange}
        >
            <ProductVariantDetailPage />
        </LocalScopeProvider>
    );
}

type PriceInput = NonNullable<VariablesOf<typeof updateProductVariantDocument>['input']['prices']>[number];

function ProductVariantDetailPage() {
    const { id } = Route.useParams();
    const { store } = Route.useSearch();
    // The prices are in a card above others, and its height depends on them.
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
    const canEditInPriceEditor = useCanEditInPriceEditor();
    const scopedApi = useScopedApi();
    const { store: linkedStore } = Route.useSearch();
    // The links to the other pages of the product stay in the Store of the link to this page.
    const storeSearch = linkedStore ? { store: linkedStore } : {};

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
                useStoreOutOfStockThreshold: entity.useStoreOutOfStockThreshold,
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
                    search: storeSearch,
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
    const [prices, taxCategoryId] = form.watch(['prices', 'taxCategoryId']);

    const priceEditor = useVariantPriceEditor(
        creatingNewEntity ? undefined : params.id,
        entity?.product.owner,
        {
            prices: entity?.prices,
            taxCategoryId,
        },
    );
    const pricesRevision = usePricesRevision(priceEditor.context.entries);
    useAvailabilityRechecks(entity?.id, [savedRevision, pricesRevision]);

    // What the page shows depends on the shop. With one Store, one Market and one price list there
    // is nothing to compare, so no Store, Market or list is named.
    const priceView = useVariantPriceGroups(priceEditor);
    const [priceTab, setPriceTab] = useState<'prices' | 'preview'>('prices');
    const [previewStoreId, setPreviewStoreId] = useState<string>();
    const variantStores = priceEditor.context.stores.data;
    const severalStores = hasSeveralStores(variantStores);
    const sellingStores = (variantStores?.items ?? [])
        .filter(item => item.status !== 'NOT_LISTED')
        .map(item => item.store);
    const onlyStore = severalStores ? undefined : variantStores?.items[0];
    const onlyStoreCheck = useVariantAvailability(onlyStore && entity?.id);
    const hasMarketProblems = onlyStoreCheck.stores.some(({ rows }) => getMarketProblems(rows).length > 0);
    const storeListings = useProductVariantStoreListings(entity?.id ?? '', VARIANT_STORES_PAGE_SIZE);
    const missingByStore = new Map<string, string[]>();
    for (const { list, missing } of priceView.groups) {
        const storeId = list.owner?.storeId;
        if (missing && storeId) {
            missingByStore.set(storeId, [...(missingByStore.get(storeId) ?? []), list.currencyCode]);
        }
    }
    const firstStoreIds = getFirstStoreIds(storeListings, missingByStore, priceView.settled);

    // The Store-scoped custom fields have a value per Store. With several Stores they have a block
    // of their own, and each Store saves its values with its own request.
    const storeFields = useStoreFieldDrafts();
    const hasStoreFields = useStoreScopedCustomFields().length > 0;
    const showsStoreFields = !!entity && isGlobal && severalStores && hasStoreFields;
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
    const draftsDirty = priceEditor.isDirty || storeFields.isDirty;
    const canSubmit =
        (variantDirty || draftsDirty) &&
        isValid &&
        priceEditor.valid &&
        storeFields.valid &&
        (!(variantDirty || storeFields.isDirty) || canUpdateVariant) &&
        !(optionsDirty && anyOptionEmpty) &&
        !duplicateOptionsError &&
        !optionCreatePermissionError &&
        !isPending &&
        !isSavingOptions &&
        !priceEditor.saving &&
        !storeFields.saving;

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
                storeFields,
                variantDirty,
                validate: () => form.trigger(),
                pricesSaved,
                onStoreFieldsFailed: () =>
                    toast.error(
                        variantDirty
                            ? t`The values of some Stores and the variant changes are unsaved.`
                            : t`The values of some Stores are unsaved.`,
                    ),
                onDraftsSaved: () => {
                    toast.success(t`Successfully updated product variant`);
                    void refreshEntity();
                },
                saveVariant: optionsDirty ? saveWithOptions : saveFields,
            });
        } finally {
            saving.current = false;
        }
    };

    // The Stores whose stock settings the variant takes: those that sell it, or the scope's Store
    // for a new variant.
    const stockStores = sellingStores.length ? sellingStores : store ? [store] : [];

    // Both the stock and the Store-scoped fields know the Stores of the first request only.
    const shownStoresNote = (
        <ShownStoresNote
            shownStores={variantStores?.items.length ?? 0}
            totalStores={variantStores?.totalItems ?? 0}
            className="mt-3"
        />
    );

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

    const showPrices = () => setPriceTab('prices');
    const showPreview = (storeId: string) => {
        setPreviewStoreId(storeId);
        setPriceTab('preview');
        document.getElementById(VARIANT_PRICES_ANCHOR)?.scrollIntoView({ block: 'start' });
    };
    const smallShop = !creatingNewEntity && priceView.isSmallShop;
    const previewProps = entity && {
        variantId: entity.id,
        productId: entity.product.id,
        firstStoreIds,
        lists: new Map(
            [...priceEditor.rows.map(row => row.list), ...priceView.options.lists].map(list => [
                list.id,
                list,
            ]),
        ),
        onShowPrices: showPrices,
        unsaved: variantDirty || draftsDirty,
        purchasable: entity.purchasable,
    };
    const priceLists = (
        <>
            {!form.formState.isDirty && draftsDirty && <NavigationConfirmation dirty />}
            {showPriceLists ? (
                <VariantPriceLists editor={priceEditor} taxCategory={taxCategoryField} />
            ) : (
                taxCategoryField
            )}
        </>
    );
    // A shop with one Store sees the listing only when there is something to do: the variant does
    // not sell in one of its Markets, a Seller offers it, or the role may pause it here but not
    // switch it off.
    const showsAvailability =
        severalStores ||
        (!!onlyStore &&
            (onlyStore.status !== 'LISTED' ||
                onlyStore.sellerListings.length > 0 ||
                entity?.purchasable?.isPurchasable === false ||
                hasMarketProblems ||
                isReadOnly));

    return (
        <Page pageId={pageId} form={form} submitHandler={saveVariant} entity={entity}>
            <PageTitle>
                {creatingNewEntity ? <Trans>New product variant</Trans> : (entity?.name ?? '')}
            </PageTitle>
            <PageActionBar>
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
                                    linkSearch={storeSearch}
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
                                search={storeSearch}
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
                    fieldScope={showsStoreFields ? 'GLOBAL' : undefined}
                />

                <PageBlock
                    column="main"
                    blockId="price-and-tax"
                    title={creatingNewEntity || smallShop ? <Trans>Price and tax</Trans> : undefined}
                >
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
                    ) : smallShop || !previewProps ? (
                        priceLists
                    ) : (
                        <Tabs value={priceTab} onValueChange={setPriceTab} className="gap-0">
                            <div className="-mt-(--card-gap) flex min-h-(--card-head) flex-wrap items-center justify-between gap-2">
                                <TabsList variant="line" className="-ms-2">
                                    <TabsTrigger value="prices">
                                        <Trans>Prices</Trans>
                                    </TabsTrigger>
                                    <TabsTrigger value="preview">
                                        <Trans>Buyer preview</Trans>
                                    </TabsTrigger>
                                </TabsList>
                                {canEditInPriceEditor && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="-me-2.5"
                                        render={
                                            <Link
                                                {...priceEditorLink(
                                                    { kind: 'variants', ids: [params.id] },
                                                    linkedStore,
                                                )}
                                            />
                                        }
                                    >
                                        <Trans>Edit prices</Trans>
                                        <ArrowUpRight data-icon="inline-end" />
                                    </Button>
                                )}
                            </div>
                            {/* The panel stays, so that unsaved prices keep their fields. */}
                            <TabsContent value="prices" keepMounted>
                                {priceLists}
                            </TabsContent>
                            <TabsContent value="preview" className="pt-2">
                                <BuyerPreview
                                    {...previewProps}
                                    firstStoreIds={
                                        previewStoreId && firstStoreIds
                                            ? [previewStoreId, ...firstStoreIds]
                                            : firstStoreIds
                                    }
                                />
                            </TabsContent>
                        </Tabs>
                    )}
                </PageBlock>
                {entity && (
                    <VariantPriceListsAnchor
                        column="main"
                        blockId="price-lists"
                        onVisibilityChange={setShowPriceLists}
                    />
                )}
                <PageBlock column="main" blockId="stock" title={<Trans>Stock</Trans>}>
                    <PageAnchor id={VARIANT_STOCK_ANCHOR} />
                    <VariantStock
                        form={form}
                        savedStockLevels={entity?.stockLevels}
                        stockReserved={entity?.stockReserved ?? 0}
                        stores={stockStores}
                        storesLoading={isScopeLoading}
                        isReadOnly={isReadOnly}
                    />
                    {shownStoresNote}
                </PageBlock>
                {showsStoreFields && (
                    <PageBlock
                        column="main"
                        blockId="store-custom-fields"
                        title={<Trans>Store-scoped custom fields</Trans>}
                    >
                        <StoreCustomFields
                            variantId={entity.id}
                            stores={sellingStores}
                            drafts={storeFields}
                            disabled={!canUpdateVariant}
                        />
                        {shownStoresNote}
                    </PageBlock>
                )}
                {entity && showsAvailability && (
                    <PageBlock column="side" blockId="availability" title={<Trans>Availability</Trans>}>
                        <PageAnchor id={VARIANT_STORES_ANCHOR} />
                        <VariantStores
                            variantId={entity.id}
                            isSellerOwned={entity.product.owner?.kind === 'SELLER'}
                            missingByStore={missingByStore}
                            firstStoreIds={firstStoreIds}
                            onShowPreview={smallShop ? undefined : showPreview}
                            problems={onlyStore && previewProps && <OnlyStoreProblems {...previewProps} />}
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
