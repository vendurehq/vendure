import { CurrencySelector } from '@/vdb/components/shared/currency-selector.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { LanguageSelector } from '@/vdb/components/shared/language-selector.js';
import { ZoneSelector } from '@/vdb/components/shared/zone-selector.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Switch } from '@/vdb/components/ui/switch.js';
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
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { Trans } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';

import { CatalogItemLists } from '../../../common/catalog-item-lists/catalog-item-lists.js';
import { withDefaultLanguage } from '../../../common/language-codes.js';
import {
    CountryMultiSelector,
    StockLocationMultiSelector,
} from '../../../common/relation-multi-selectors.js';
import { SettingsStoreLabel } from '../../../common/settings-store/settings-store-label.js';
import { SettingsStoreScope } from '../../../common/settings-store/settings-store-scope.js';
import {
    getSettingsPageScope,
    SettingsStore,
    validateStoreIdSearch,
} from '../../../common/settings-store/settings-store.js';
import { StorePicker } from '../../../common/settings-store/store-picker.js';
import { TaxCountrySelect } from '../../../common/tax-country-select.js';
import { ReturnToVariant, StorefrontCheck } from '../_stores/components/store-market-setup.js';
import { validateSetupSearch } from '../_stores/utils/market-setup.js';

import { MARKET_DETAIL_PAGE_ID, useMarketDetail } from './hooks/use-market-detail.js';
import { marketDetailDocument } from './markets.graphql.js';

// A literal, so the skeleton check can read it; the type keeps it equal to the hook's
const pageId: typeof MARKET_DETAIL_PAGE_ID = 'market-detail';

export const Route = createFileRoute('/_authenticated/_markets/markets_/$id')({
    component: MarketDetailPage,
    // The Store of a new Market, when it is not the active Store
    validateSearch: validateSetupSearch,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'main-form', rows: 2 },
                { column: 'main', blockId: 'market-tax', rows: 2, title: true },
                { column: 'main', blockId: 'market-reach', title: true },
                { column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'Market' },
                { column: 'main', blockId: 'market-assortment', content: 'list', rows: 2, title: true },
                { column: 'side', blockId: 'market-store', content: 'list', rows: 1, title: true },
            ],
        },
    },
    loader: detailPageRouteLoader({
        pageId,
        // The scope of the page's SettingsStoreScope
        localScope: (location, scopes) =>
            getSettingsPageScope({
                scopes,
                record: 'Market',
                storeId: validateStoreIdSearch(location.search).storeId,
            }),
        queryDocument: marketDetailDocument,
        breadcrumb(isNew, entity) {
            return [
                { path: '/markets', label: <Trans>Markets</Trans> },
                isNew ? <Trans>New market</Trans> : entity?.code,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function MarketDetailPage() {
    const search = Route.useSearch();
    return (
        <SettingsStoreScope record="Market" pickedStoreId={search.storeId}>
            {settingsStore => <MarketDetail settingsStore={settingsStore} />}
        </SettingsStoreScope>
    );
}

function MarketDetail({ settingsStore }: Readonly<{ settingsStore: SettingsStore }>) {
    const params = Route.useParams();
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    const { variantId } = search;
    const { hasPermissions } = usePermissions();
    const { form, submitHandler, entity, isPending, creatingNewEntity, canUpdate, assortment } =
        useMarketDetail(params.id, settingsStore.storeId, variantId);
    const availableLanguageCodes = form.watch('availableLanguageCodes');

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{creatingNewEntity ? <Trans>New market</Trans> : (entity?.code ?? '')}</PageTitle>
            <PageActionBar>
                <ActionBarItem
                    itemId="save-button"
                    requiresPermission={
                        creatingNewEntity
                            ? ['CreateSettings', 'CreateMarket']
                            : ['UpdateSettings', 'UpdateMarket']
                    }
                >
                    <Button type="submit" disabled={!form.formState.isDirty || isPending}>
                        {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                <PageBlock column="main" blockId="main-form">
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="code"
                            label={<Trans>Code</Trans>}
                            description={
                                entity?.isDefault ? (
                                    <Trans>The code of a Store's default market is the Store's code.</Trans>
                                ) : undefined
                            }
                            render={({ field }) => <Input {...field} disabled={entity?.isDefault} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="currencyCode"
                            label={<Trans>Currency</Trans>}
                            description={
                                <Trans>
                                    Markets in the same currency can share a base price. A price list applies
                                    to the whole Market.
                                </Trans>
                            }
                            render={({ field }) => (
                                <CurrencySelector
                                    value={field.value ?? ''}
                                    onChange={field.onChange}
                                    multiple={false}
                                />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="availableLanguageCodes"
                            label={<Trans>Available languages</Trans>}
                            description={<Trans>Defaults to the default language.</Trans>}
                            render={({ field }) => (
                                <LanguageSelector
                                    value={field.value ?? []}
                                    onChange={field.onChange}
                                    multiple={true}
                                />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="defaultLanguageCode"
                            label={<Trans>Default language</Trans>}
                            render={({ field }) => (
                                <LanguageSelector
                                    value={field.value ?? ''}
                                    onChange={field.onChange}
                                    multiple={false}
                                    availableLanguageCodes={withDefaultLanguage(
                                        availableLanguageCodes,
                                        field.value,
                                    )}
                                />
                            )}
                        />
                    </DetailFormGrid>
                </PageBlock>
                <PageBlock column="main" blockId="market-tax" title={<Trans>Tax and zones</Trans>}>
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="pricesIncludeTax"
                            label={<Trans>Prices include tax for default tax zone</Trans>}
                            render={({ field }) => (
                                <Switch checked={field.value ?? false} onCheckedChange={field.onChange} />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="taxCountryCode"
                            label={<Trans>Tax country</Trans>}
                            description={
                                <Trans>
                                    The country whose tax rate the entered prices include, normally your own.
                                    It should be in the default tax zone.
                                </Trans>
                            }
                            render={({ field }) => (
                                <TaxCountrySelect value={field.value} onChange={field.onChange} />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="defaultTaxZoneId"
                            label={<Trans>Default tax zone</Trans>}
                            render={({ field }) => (
                                <ZoneSelector value={field.value ?? ''} onChange={field.onChange} />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="defaultShippingZoneId"
                            label={<Trans>Default shipping zone</Trans>}
                            render={({ field }) => (
                                <ZoneSelector value={field.value ?? ''} onChange={field.onChange} />
                            )}
                        />
                    </DetailFormGrid>
                </PageBlock>
                <PageBlock column="main" blockId="market-reach" title={<Trans>Countries and stock</Trans>}>
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="countryIds"
                            label={<Trans>Countries</Trans>}
                            description={
                                <Trans>
                                    Leaving this empty allows every country. Adding a country does not select
                                    this Market on the storefront or remove the country from other Markets.
                                </Trans>
                            }
                            render={({ field }) => (
                                <CountryMultiSelector value={field.value} onChange={field.onChange} />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="stockLocationIds"
                            label={<Trans>Stock locations</Trans>}
                            description={<Trans>None means all of the Store's stock locations.</Trans>}
                            render={({ field }) => (
                                <StockLocationMultiSelector
                                    storeId={entity?.storeId ?? settingsStore.storeId}
                                    value={field.value}
                                    onChange={field.onChange}
                                />
                            )}
                        />
                    </DetailFormGrid>
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="Market" control={form.control} />
                {entity ? (
                    <PageBlock
                        column="main"
                        blockId="market-assortment"
                        title={<Trans>Assortment list</Trans>}
                    >
                        <CatalogItemLists
                            {...assortment}
                            canUpdate={canUpdate}
                            description={
                                <Trans>
                                    The products and variants of the Store's catalog which are not sold in
                                    this Market.
                                </Trans>
                            }
                        />
                    </PageBlock>
                ) : null}
                {creatingNewEntity && (settingsStore.needsStore || settingsStore.storeId || variantId) ? (
                    <PageBlock column="side" blockId="market-store" title={<Trans>Store</Trans>}>
                        {settingsStore.needsStore ? (
                            <StorePicker
                                value={settingsStore.storeId}
                                onChange={storeId => navigate({ to: '.', search: { storeId, variantId } })}
                            />
                        ) : settingsStore.storeId ? (
                            <SettingsStoreLabel storeId={settingsStore.storeId} />
                        ) : null}
                        <ReturnToVariant variantId={variantId} />
                    </PageBlock>
                ) : null}
                {entity ? (
                    <PageBlock column="side" blockId="market-store" title={<Trans>Store</Trans>}>
                        <div className="flex flex-col gap-3 text-sm">
                            {hasPermissions(['ReadStore']) ? (
                                <p className="text-foreground-secondary">
                                    <Trans>
                                        <TextLink
                                            render={
                                                <Link
                                                    to="/stores/$id"
                                                    params={{ id: entity.storeId }}
                                                    search={{ variantId }}
                                                />
                                            }
                                        >
                                            Open the Store
                                        </TextLink>{' '}
                                        to check which sales channels allow this Market and which use it by
                                        default.
                                    </Trans>
                                </p>
                            ) : (
                                <Trans>
                                    Ask a Store administrator to check the sales channels for this Market.
                                </Trans>
                            )}
                            <StorefrontCheck />
                            <ReturnToVariant variantId={variantId} />
                        </div>
                    </PageBlock>
                ) : null}
            </PageLayout>
        </Page>
    );
}
