import { NumberInput } from '@/vdb/components/data-input/number-input.js';
import { CountrySelect } from '@/vdb/components/shared/country-select.js';
import { CurrencySelector } from '@/vdb/components/shared/currency-selector.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { LanguageSelector } from '@/vdb/components/shared/language-selector.js';
import { StoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { StoreColorPicker } from '@/vdb/components/shared/store-color-picker.js';
import { ZoneSelector } from '@/vdb/components/shared/zone-selector.js';
import { Button } from '@/vdb/components/ui/button.js';
import { DropdownMenuItem } from '@/vdb/components/ui/dropdown-menu.js';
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
import { useIsMobile } from '@/vdb/hooks/use-mobile.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreColors } from '@/vdb/hooks/use-store-colors.js';
import { useHasOnlyStore } from '@/vdb/hooks/use-store-count.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { useState } from 'react';

import { EnumSelect } from '../../../common/enum-select.js';
import { withDefaultLanguage } from '../../../common/language-codes.js';
import { validateSetupSearch } from '../../../common/market-setup/market-setup.js';

import { CustomerPoolSelector } from './components/customer-pool-selector.js';
import { StoreMarketsTable } from './components/store-markets-table.js';
import { StoreSalesChannelsTable } from './components/store-sales-channels-table.js';
import { StoreScope } from './components/store-scope.js';
import { StoreSellingIn } from './components/store-selling-in.js';
import { STORE_DETAIL_PAGE_ID, useStoreDetail } from './hooks/use-store-detail.js';
import { useStoreSetup } from './hooks/use-store-setup.js';
import { storeDetailDocument } from './stores.graphql.js';

// A literal, so the skeleton check can read it; the type keeps it equal to the hook's
const pageId: typeof STORE_DETAIL_PAGE_ID = 'store-detail';

export const Route = createFileRoute('/_authenticated/_stores/stores_/$id')({
    component: StoreDetailPage,
    validateSearch: validateSetupSearch,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'main-form', rows: 3 },
                { column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'Store' },
                // The route does not know how much of the Store is set up. A small shop gets one line, and
                // others a second table. Both change only the end of the main column.
                { column: 'main', blockId: 'markets', content: 'list', rows: 2, title: true },
                { column: 'side', blockId: 'stock', rows: 2, title: true },
            ],
        },
    },
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: storeDetailDocument,
        breadcrumb(isNew, entity) {
            return [
                { path: '/stores', label: <StoresCrumb /> },
                isNew ? <Trans>New Store</Trans> : <StoreCodeLabel code={entity?.code ?? ''} />,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

/** Named like the entry of the sidebar */
function StoresCrumb() {
    return useHasOnlyStore() ? <Trans>Store</Trans> : <Trans>Stores</Trans>;
}

// On a phone the action bar shows only the primary action, and /stores opens a sole Store
// again, so the way back to the list moves into the page menu.
function StoreListMenuItem() {
    return (
        <DropdownMenuItem render={<Link to="/stores" search={{ list: true }} />}>
            <Trans>Store list</Trans>
        </DropdownMenuItem>
    );
}

function StoreDetailPage() {
    const params = Route.useParams();
    const isMobile = useIsMobile();
    const { variantId } = Route.useSearch();
    const { hasPermissions } = usePermissions();
    // The Dashboard's scope, which the pages that the Markets block links to work in
    const { scope: dashboardScope } = useScope();
    const { t } = useLingui();
    const { form, submitHandler, entity, isPending, creatingNewEntity, canChangePool } = useStoreDetail(
        params.id,
    );
    const { canEdit: canEditColors, isAvailable: colorsAvailable } = useStoreColors();
    const availableLanguageCodes = form.watch('availableLanguageCodes');
    const setup = useStoreSetup(entity?.id);
    const [tablesRequested, setTablesRequested] = useState(false);
    // A visit from a variant is there for the Markets and their prices
    const showLine = setup.isSimple && !tablesRequested && !variantId;

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>
                {creatingNewEntity ? <Trans>New Store</Trans> : <StoreCodeLabel code={entity?.code ?? ''} />}
            </PageTitle>
            <PageActionBar dropdownMenuItems={isMobile ? [{ component: StoreListMenuItem }] : undefined}>
                <ActionBarItem itemId="store-list">
                    <Button variant="outline" render={<Link to="/stores" search={{ list: true }} />}>
                        <Trans>Store list</Trans>
                    </Button>
                </ActionBarItem>
                <ActionBarItem
                    itemId="save-button"
                    requiresPermission={creatingNewEntity ? ['CreateStore'] : ['UpdateStore']}
                >
                    {/* Not gated on isValid: submitting shows why an untouched form is invalid */}
                    <Button type="submit" disabled={!form.formState.isDirty || isPending}>
                        {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                <PageBlock
                    column="main"
                    blockId="main-form"
                    description={
                        creatingNewEntity ? (
                            <>
                                <Trans>
                                    Create a Store for separate orders and teams. For a new web shop, app or
                                    till that shares them, add a Sales Channel to the existing Store.
                                </Trans>
                                {hasPermissions(['CreateSeller']) && (
                                    <>
                                        {' '}
                                        <Trans>
                                            To sell the products of another business in an existing Store,{' '}
                                            <TextLink
                                                render={<Link to="/sellers/$id" params={{ id: 'new' }} />}
                                            >
                                                add a Seller
                                            </TextLink>
                                            .
                                        </Trans>
                                    </>
                                )}
                            </>
                        ) : undefined
                    }
                >
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="code"
                            label={<Trans>Code</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="token"
                            label={<Trans>Token</Trans>}
                            description={
                                creatingNewEntity ? (
                                    <Trans>The token of the Store's default Sales Channel.</Trans>
                                ) : (
                                    <Trans>Leave blank to keep the default Sales Channel's token.</Trans>
                                )
                            }
                            render={({ field }) => <Input {...field} />}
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
                                    availableLanguageCodes={
                                        creatingNewEntity
                                            ? withDefaultLanguage(availableLanguageCodes, field.value)
                                            : undefined
                                    }
                                />
                            )}
                        />
                        {canChangePool ? (
                            <FormFieldWrapper
                                control={form.control}
                                name="poolId"
                                label={<Trans>Customer pool</Trans>}
                                description={
                                    creatingNewEntity ? (
                                        <>
                                            <Trans>
                                                Stores in the same pool share customer accounts. Leave blank
                                                for the default pool or choose a separate pool before taking
                                                orders.
                                            </Trans>
                                            {hasPermissions(['CreateCustomerPool']) && (
                                                <>
                                                    {' '}
                                                    <TextLink
                                                        render={
                                                            <Link
                                                                to="/customer-pools/$id"
                                                                params={{ id: 'new' }}
                                                            />
                                                        }
                                                    >
                                                        <Trans>Create a customer pool</Trans>
                                                    </TextLink>
                                                </>
                                            )}
                                        </>
                                    ) : undefined
                                }
                                render={({ field }) => (
                                    <CustomerPoolSelector
                                        value={field.value ?? undefined}
                                        onChange={field.onChange}
                                    />
                                )}
                            />
                        ) : creatingNewEntity ? (
                            <p className="text-sm text-foreground-secondary">
                                <Trans>Customers share accounts with Stores in the default pool.</Trans>
                            </p>
                        ) : null}
                        <FormFieldWrapper
                            control={form.control}
                            name="globalCatalog"
                            label={<Trans>Global catalog</Trans>}
                            description={
                                form.watch('globalCatalog') === 'ALL_EXCEPT' ? (
                                    <Trans>
                                        Includes current and future global products and collections
                                        automatically. Items paused in this Store stay paused.
                                    </Trans>
                                ) : (
                                    <Trans>
                                        Only listed global products and collections are included. New imports
                                        also need a listing in this Store.
                                    </Trans>
                                )
                            }
                            render={({ field }) => (
                                <EnumSelect
                                    value={field.value}
                                    onChange={field.onChange}
                                    ariaLabel={t`Global catalog`}
                                    options={{ ONLY: t`Listed items only`, ALL_EXCEPT: t`All global items` }}
                                />
                            )}
                        />
                    </DetailFormGrid>
                </PageBlock>
                {creatingNewEntity ? (
                    <PageBlock
                        column="main"
                        blockId="default-market-settings"
                        title={<Trans>Default Market</Trans>}
                        description={
                            <Trans>The settings of the Market which is created with the Store.</Trans>
                        }
                    >
                        <DetailFormGrid>
                            <FormFieldWrapper
                                control={form.control}
                                name="currencyCode"
                                label={<Trans>Currency</Trans>}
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
                                render={({ field }) => (
                                    <CountrySelect
                                        clearable
                                        aria-label={t`Tax country`}
                                        value={field.value}
                                        onChange={field.onChange}
                                    />
                                )}
                            />
                        </DetailFormGrid>
                    </PageBlock>
                ) : null}
                <CustomFieldsPageBlock column="main" entityType="Store" control={form.control} />
                {entity && showLine ? (
                    <PageBlock column="main" blockId="markets">
                        <StoreScope storeId={entity.id} record="Market">
                            <StoreSellingIn
                                storeId={entity.id}
                                market={setup.market}
                                onShowTables={() => setTablesRequested(true)}
                            />
                        </StoreScope>
                    </PageBlock>
                ) : null}
                {entity && !showLine ? (
                    <PageBlock column="main" blockId="markets" title={<Trans>Markets</Trans>}>
                        <StoreScope storeId={entity.id} record="Market">
                            <StoreMarketsTable
                                storeId={entity.id}
                                defaultMarket={entity.defaultMarket}
                                variantId={variantId}
                                dashboardScope={dashboardScope}
                                takesFocus={tablesRequested}
                            />
                        </StoreScope>
                    </PageBlock>
                ) : null}
                {entity && !showLine ? (
                    <PageBlock
                        column="main"
                        blockId="sales-channels"
                        title={<Trans>Sales Channels</Trans>}
                        description={
                            <Trans>
                                Connect a web shop, app or till that shares this Store's orders and team.
                            </Trans>
                        }
                    >
                        <StoreScope storeId={entity.id} record="SalesChannel">
                            <StoreSalesChannelsTable
                                storeId={entity.id}
                                defaultMarket={entity.defaultMarket}
                                variantId={variantId}
                            />
                        </StoreScope>
                    </PageBlock>
                ) : null}
                <PageBlock
                    column="side"
                    blockId="stock"
                    title={<Trans>Stock defaults</Trans>}
                    description={
                        hasPermissions(['ReadStockLocation']) ? (
                            <Trans>
                                After saving, assign a shared location or create one for this Store in{' '}
                                <TextLink render={<Link to="/stock-locations" />}>Stock locations</TextLink>.
                            </Trans>
                        ) : (
                            <Trans>
                                Ask a Store administrator to assign shared or separate stock locations.
                            </Trans>
                        )
                    }
                >
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="trackInventory"
                            label={<Trans>Track inventory by default</Trans>}
                            description={
                                <Trans>
                                    When tracked, stock levels are adjusted as products are sold in this
                                    Store. Product variants and individual stock levels can override this.
                                </Trans>
                            }
                            render={({ field }) => (
                                <Switch checked={field.value ?? true} onCheckedChange={field.onChange} />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="outOfStockThreshold"
                            label={<Trans>Out of stock threshold</Trans>}
                            description={
                                <Trans>
                                    Sets the stock level at which a variant is considered to be out of stock
                                    in this Store. Using a negative value enables backorder support. Product
                                    variants can override this.
                                </Trans>
                            }
                            render={({ field }) => <NumberInput {...field} />}
                        />
                    </DetailFormGrid>
                </PageBlock>
                {!creatingNewEntity && entity && canEditColors && colorsAvailable ? (
                    <PageBlock
                        column="side"
                        blockId="appearance"
                        title={<Trans>Appearance</Trans>}
                        description={<Trans>Choose the shared marker color used for this Store.</Trans>}
                    >
                        <StoreColorPicker storeId={entity.id} />
                    </PageBlock>
                ) : null}
            </PageLayout>
        </Page>
    );
}
