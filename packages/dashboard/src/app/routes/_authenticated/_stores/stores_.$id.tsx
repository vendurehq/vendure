import { NumberInput } from '@/vdb/components/data-input/number-input.js';
import { CurrencySelector } from '@/vdb/components/shared/currency-selector.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { LanguageSelector } from '@/vdb/components/shared/language-selector.js';
import { StoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { StoreColorPicker } from '@/vdb/components/shared/store-color-picker.js';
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
import { useStoreColors } from '@/vdb/hooks/use-store-colors.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';

import { EnumSelect } from '../../../common/enum-select.js';
import { withDefaultLanguage } from '../../../common/language-codes.js';
import { TaxCountrySelect } from '../../../common/tax-country-select.js';

import { CustomerPoolSelector } from './components/customer-pool-selector.js';
import { StoreDefaultMarket } from './components/store-default-market.js';
import { StoreMarketsTable } from './components/store-markets-table.js';
import { StoreSalesChannelsTable } from './components/store-sales-channels-table.js';
import { STORE_DETAIL_PAGE_ID, useStoreDetail } from './hooks/use-store-detail.js';
import { storeDetailDocument } from './stores.graphql.js';

// A literal, so the skeleton check can read it; the type keeps it equal to the hook's
const pageId: typeof STORE_DETAIL_PAGE_ID = 'store-detail';

export const Route = createFileRoute('/_authenticated/_stores/stores_/$id')({
    component: StoreDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'main-form', rows: 3 },
                { column: 'main', blockId: 'store-stock', title: true },
                { column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'Store' },
                { column: 'main', blockId: 'store-markets', content: 'list', rows: 2, title: true },
                { column: 'main', blockId: 'store-sales-channels', content: 'list', rows: 2, title: true },
                { column: 'side', blockId: 'store-default-market', content: 'list', rows: 2, title: true },
            ],
        },
    },
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: storeDetailDocument,
        breadcrumb(isNew, entity) {
            return [
                { path: '/stores', label: <Trans>Stores</Trans> },
                isNew ? <Trans>New store</Trans> : <StoreCodeLabel code={entity?.code ?? ''} />,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function StoreDetailPage() {
    const params = Route.useParams();
    const { t } = useLingui();
    const { form, submitHandler, entity, isPending, creatingNewEntity, canChangePool } = useStoreDetail(
        params.id,
    );
    const { canEdit: canEditColors, isAvailable: colorsAvailable } = useStoreColors();
    const availableLanguageCodes = form.watch('availableLanguageCodes');

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>
                {creatingNewEntity ? <Trans>New store</Trans> : <StoreCodeLabel code={entity?.code ?? ''} />}
            </PageTitle>
            <PageActionBar>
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
                <PageBlock column="main" blockId="main-form">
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
                                    <Trans>The token of the Store's default sales channel.</Trans>
                                ) : (
                                    <Trans>Leave blank to keep the default sales channel's token.</Trans>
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
                                        <Trans>Defaults to the default pool.</Trans>
                                    ) : undefined
                                }
                                render={({ field }) => (
                                    <CustomerPoolSelector
                                        value={field.value ?? undefined}
                                        onChange={field.onChange}
                                    />
                                )}
                            />
                        ) : null}
                        <FormFieldWrapper
                            control={form.control}
                            name="globalCatalog"
                            label={<Trans>Global catalog</Trans>}
                            description={
                                <Trans>
                                    Whether the Store sells every global product and collection, or only those
                                    listed in it.
                                </Trans>
                            }
                            render={({ field }) => (
                                <EnumSelect
                                    value={field.value}
                                    onChange={field.onChange}
                                    ariaLabel={t`Global catalog`}
                                    options={{ SELECTED: t`Listed items only`, ALL: t`All global items` }}
                                />
                            )}
                        />
                    </DetailFormGrid>
                </PageBlock>
                {creatingNewEntity ? (
                    <PageBlock
                        column="main"
                        blockId="store-default-market-settings"
                        title={<Trans>Default market</Trans>}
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
                                    <TaxCountrySelect value={field.value} onChange={field.onChange} />
                                )}
                            />
                        </DetailFormGrid>
                    </PageBlock>
                ) : null}
                <PageBlock column="main" blockId="store-stock" title={<Trans>Stock</Trans>}>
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
                <CustomFieldsPageBlock column="main" entityType="Store" control={form.control} />
                {entity ? (
                    <>
                        <PageBlock column="main" blockId="store-markets" title={<Trans>Markets</Trans>}>
                            <StoreMarketsTable storeId={entity.id} />
                        </PageBlock>
                        <PageBlock
                            column="main"
                            blockId="store-sales-channels"
                            title={<Trans>Sales channels</Trans>}
                        >
                            <StoreSalesChannelsTable storeId={entity.id} />
                        </PageBlock>
                        <PageBlock
                            column="side"
                            blockId="store-default-market"
                            title={<Trans>Default market</Trans>}
                        >
                            <StoreDefaultMarket market={entity.defaultMarket} />
                        </PageBlock>
                    </>
                ) : null}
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
