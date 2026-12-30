import { CountrySelect } from '@/vdb/components/shared/country-select.js';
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
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';

import { CatalogItemLists } from '../../../common/catalog-item-lists/catalog-item-lists.js';
import { withDefaultLanguage } from '../../../common/language-codes.js';
import { validateSetupSearch } from '../../../common/market-setup/market-setup.js';
import { ReturnToVariant, StorefrontCheck } from '../../../common/market-setup/store-market-setup.js';
import { StockLocationMultiSelector } from '../../../common/relation-multi-selectors.js';
import { validateSettingsPageSearch } from '../../../common/store-search.js';
import { SettingsPageStoreField } from '../../../common/store-settings-page/settings-page-store-field.js';
import { SettingsPageStoreLabel } from '../../../common/store-settings-page/settings-page-store-label.js';
import { SettingsPageStoreScope } from '../../../common/store-settings-page/settings-page-store-scope.js';
import {
    getSettingsPageScope,
    SettingsPageStore,
} from '../../../common/store-settings-page/settings-page-store.js';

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
                { column: 'main', blockId: 'tax', rows: 2, title: true },
                { column: 'main', blockId: 'reach', title: true },
                { column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'Market' },
                { column: 'main', blockId: 'assortment', content: 'list', rows: 2, title: true },
                { column: 'side', blockId: 'store', content: 'list', rows: 1, title: true },
            ],
        },
    },
    loader: detailPageRouteLoader({
        pageId,
        // The scope of the page's SettingsPageStoreScope
        localScope: (location, scopes) =>
            getSettingsPageScope({
                scopes,
                record: 'Market',
                storeId: validateSettingsPageSearch(location.search).store,
            }),
        queryDocument: marketDetailDocument,
        breadcrumb(isNew, entity) {
            return [
                { path: '/markets', label: <Trans>Markets</Trans> },
                isNew ? <Trans>New Market</Trans> : entity?.code,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function MarketDetailPage() {
    const search = Route.useSearch();
    return (
        <SettingsPageStoreScope record="Market" pickedStoreId={search.store}>
            {settingsPageStore => <MarketDetail settingsPageStore={settingsPageStore} />}
        </SettingsPageStoreScope>
    );
}

function MarketDetail({ settingsPageStore }: Readonly<{ settingsPageStore: SettingsPageStore }>) {
    const params = Route.useParams();
    const search = Route.useSearch();
    const { variantId } = search;
    const severalStores = useStoreCount() > 1;
    const { hasPermissions } = usePermissions();
    const { t } = useLingui();
    const { form, submitHandler, entity, isPending, creatingNewEntity, canUpdate, assortment } =
        useMarketDetail(params.id, settingsPageStore, variantId);
    const availableLanguageCodes = form.watch('availableLanguageCodes');
    const isStoreMissing = settingsPageStore.needsStore && !settingsPageStore.storeId;
    // The Store of a new Market which the administrator doesn't pick, as from the page of that Store
    const fixedStoreId = settingsPageStore.needsStore ? undefined : settingsPageStore.storeId;

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{creatingNewEntity ? <Trans>New Market</Trans> : (entity?.code ?? '')}</PageTitle>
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
                        {creatingNewEntity && settingsPageStore.picksStore ? (
                            <SettingsPageStoreField form={form} />
                        ) : null}
                        <FormFieldWrapper
                            control={form.control}
                            name="code"
                            label={<Trans>Code</Trans>}
                            description={
                                entity?.isDefault ? (
                                    <Trans>The code of a Store's default Market is the Store's code.</Trans>
                                ) : undefined
                            }
                            render={({ field }) => <Input {...field} disabled={entity?.isDefault} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="currencyCode"
                            label={<Trans>Currency</Trans>}
                            description={
                                <>
                                    <Trans>
                                        Markets in the same currency can share a base price. A price list
                                        applies to the whole Market.
                                    </Trans>
                                    {entity && (
                                        <>
                                            {' '}
                                            <Trans>
                                                If you change the currency, price lists in other currencies
                                                stop applying to this Market. If such a list applies only to
                                                this Market, it is disabled.
                                            </Trans>
                                        </>
                                    )}
                                    {entity?.isDefault && (
                                        <>
                                            {' '}
                                            <Trans>
                                                The Store's base prices change to the new currency without
                                                conversion: the amounts stay the same. They do not change if
                                                the Store already has a base price list in the new currency,
                                                or if another Market of the Store keeps the old currency.
                                            </Trans>
                                        </>
                                    )}
                                </>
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
                <PageBlock column="main" blockId="tax" title={<Trans>Tax and zones</Trans>}>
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
                                <CountrySelect
                                    clearable
                                    aria-label={t`Tax country`}
                                    value={field.value}
                                    onChange={field.onChange}
                                />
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
                <PageBlock column="main" blockId="reach" title={<Trans>Countries and stock</Trans>}>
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
                                <CountrySelect multiple value={field.value} onChange={field.onChange} />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="stockLocationIds"
                            label={<Trans>Stock locations</Trans>}
                            description={<Trans>None means all of the Store's stock locations.</Trans>}
                            render={({ field }) => (
                                <StockLocationMultiSelector
                                    storeId={entity?.storeId ?? settingsPageStore.storeId}
                                    disabled={creatingNewEntity && isStoreMissing}
                                    value={field.value}
                                    onChange={field.onChange}
                                />
                            )}
                        />
                    </DetailFormGrid>
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="Market" control={form.control} />
                {entity ? (
                    <PageBlock column="main" blockId="assortment" title={<Trans>Assortment list</Trans>}>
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
                {creatingNewEntity && (fixedStoreId || variantId) ? (
                    <PageBlock
                        column="side"
                        blockId="store"
                        title={fixedStoreId ? <Trans>Store</Trans> : undefined}
                    >
                        {fixedStoreId ? <SettingsPageStoreLabel storeId={fixedStoreId} /> : null}
                        <ReturnToVariant variantId={variantId} />
                    </PageBlock>
                ) : null}
                {entity ? (
                    <PageBlock column="side" blockId="store" title={<Trans>Store</Trans>}>
                        <div className="flex flex-col gap-3 text-sm">
                            {severalStores ? <SettingsPageStoreLabel storeId={entity.storeId} /> : null}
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
                                        to check which Sales Channels allow this Market and which use it by
                                        default.
                                    </Trans>
                                </p>
                            ) : (
                                <Trans>
                                    Ask a Store administrator to check the Sales Channels for this Market.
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
