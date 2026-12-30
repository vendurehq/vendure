import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { MultiSelect } from '@/vdb/components/shared/multi-select.js';
import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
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
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { TriangleAlert } from 'lucide-react';

import { CatalogItemLists } from '../../../common/catalog-item-lists/catalog-item-lists.js';
import { EnumSelect } from '../../../common/enum-select.js';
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

import { SALES_CHANNEL_DETAIL_PAGE_ID, useSalesChannelDetail } from './hooks/use-sales-channel-detail.js';
import { salesChannelDetailDocument } from './sales-channels.graphql.js';

// A literal, so the skeleton check can read it; the type keeps it equal to the hook's
const pageId: typeof SALES_CHANNEL_DETAIL_PAGE_ID = 'sales-channel-detail';

export const Route = createFileRoute('/_authenticated/_sales-channels/sales-channels_/$id')({
    component: SalesChannelDetailPage,
    // The Store of a new SalesChannel, when it is not the active Store
    validateSearch: validateSetupSearch,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'main-form', rows: 3 },
                {
                    column: 'main',
                    blockId: 'custom-fields',
                    content: 'custom-fields',
                    entityType: 'SalesChannel',
                },
                {
                    column: 'main',
                    blockId: 'assortment',
                    content: 'list',
                    rows: 2,
                    title: true,
                },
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
                record: 'SalesChannel',
                storeId: validateSettingsPageSearch(location.search).store,
            }),
        queryDocument: salesChannelDetailDocument,
        breadcrumb(isNew, entity) {
            return [
                { path: '/sales-channels', label: <Trans>Sales Channels</Trans> },
                isNew ? <Trans>New Sales Channel</Trans> : entity?.code,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function SalesChannelDetailPage() {
    const search = Route.useSearch();
    return (
        <SettingsPageStoreScope record="SalesChannel" pickedStoreId={search.store}>
            {settingsPageStore => <SalesChannelDetail settingsPageStore={settingsPageStore} />}
        </SettingsPageStoreScope>
    );
}

function SalesChannelDetail({ settingsPageStore }: Readonly<{ settingsPageStore: SettingsPageStore }>) {
    const params = Route.useParams();
    const search = Route.useSearch();
    const { variantId } = search;
    const severalStores = useStoreCount() > 1;
    const { t } = useLingui();
    const {
        form,
        submitHandler,
        entity,
        isPending,
        creatingNewEntity,
        storeId,
        markets,
        marketOptions,
        canUpdate,
        assortmentLists,
    } = useSalesChannelDetail(params.id, settingsPageStore, variantId);

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>
                {creatingNewEntity ? <Trans>New Sales Channel</Trans> : (entity?.code ?? '')}
            </PageTitle>
            <PageActionBar>
                <ActionBarItem
                    itemId="save-button"
                    requiresPermission={
                        creatingNewEntity
                            ? ['CreateSettings', 'CreateSalesChannel']
                            : ['UpdateSettings', 'UpdateSalesChannel']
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
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="token"
                            label={<Trans>Token</Trans>}
                            description={
                                <Trans>
                                    Shop API requests send it to name the Sales Channel. A random token is
                                    generated when it is left empty.
                                </Trans>
                            }
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="allowedMarketIds"
                            label={<Trans>Allowed Markets</Trans>}
                            description={
                                <Trans>
                                    Leave empty to allow all current and future Markets of this Store.
                                </Trans>
                            }
                            render={({ field }) => (
                                <MultiSelect
                                    value={field.value ?? []}
                                    onChange={field.onChange}
                                    multiple={true}
                                    disabled={!markets.complete}
                                    items={marketOptions}
                                />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="defaultMarketId"
                            label={<Trans>Default Market</Trans>}
                            description={
                                <Trans>
                                    Choose an allowed Market for visits without a Market code. Leave blank to
                                    use the Store default if allowed, or the first allowed Market.
                                </Trans>
                            }
                            render={({ field }) => (
                                <MultiSelect
                                    value={field.value ?? ''}
                                    onChange={field.onChange}
                                    multiple={false}
                                    disabled={!markets.complete}
                                    items={marketOptions}
                                />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="assortment"
                            label={<Trans>Assortment</Trans>}
                            description={
                                creatingNewEntity ? undefined : (
                                    <Trans>
                                        Changing it empties the list of products and variants below.
                                    </Trans>
                                )
                            }
                            render={({ field }) => (
                                <EnumSelect
                                    value={field.value}
                                    onChange={field.onChange}
                                    ariaLabel={t`Assortment`}
                                    options={{
                                        ALL_EXCEPT: t`All except the listed items`,
                                        ONLY: t`Only the listed items`,
                                    }}
                                />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="stockLocationIds"
                            label={<Trans>Stock locations</Trans>}
                            description={
                                <Trans>
                                    Together with the Market's. None means all of the Store's stock locations.
                                </Trans>
                            }
                            render={({ field }) => (
                                <StockLocationMultiSelector
                                    storeId={storeId}
                                    disabled={!storeId}
                                    value={field.value}
                                    onChange={field.onChange}
                                />
                            )}
                        />
                    </DetailFormGrid>
                    {/* Without a Store there are no Markets to choose from yet */}
                    {!storeId ? null : markets.loading || markets.fetching ? (
                        <LoadingState variant="spinner" label={<Trans>Loading Markets…</Trans>} />
                    ) : markets.hasMore && !markets.error ? (
                        <Button type="button" variant="outline" size="sm" onClick={markets.loadMore}>
                            <Trans>
                                Load more Markets to edit ({markets.items.length} of {markets.total})
                            </Trans>
                        </Button>
                    ) : !markets.complete ? (
                        <ErrorState
                            size="sm"
                            icon={<TriangleAlert />}
                            title={<Trans>Could not load Market choices</Trans>}
                            onRetry={markets.canRead ? markets.retry : undefined}
                        />
                    ) : null}
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="SalesChannel" control={form.control} />
                {entity ? (
                    <PageBlock column="main" blockId="assortment" title={<Trans>Assortment list</Trans>}>
                        <CatalogItemLists
                            {...assortmentLists}
                            canUpdate={canUpdate}
                            description={
                                entity.assortment === 'ONLY' ? (
                                    <Trans>The Sales Channel offers only these products and variants.</Trans>
                                ) : (
                                    <Trans>
                                        The Sales Channel offers everything the Store sells except these.
                                    </Trans>
                                )
                            }
                        />
                    </PageBlock>
                ) : null}
                {creatingNewEntity && settingsPageStore.needsStore ? (
                    variantId ? (
                        <PageBlock column="side" blockId="store">
                            <ReturnToVariant variantId={variantId} />
                        </PageBlock>
                    ) : null
                ) : storeId ? (
                    <PageBlock column="side" blockId="store" title={<Trans>Store</Trans>}>
                        <div className="flex flex-col gap-3 text-sm">
                            {severalStores ? <SettingsPageStoreLabel storeId={storeId} /> : null}
                            <PermissionGuard requires={['ReadStore']}>
                                <TextLink
                                    render={
                                        <Link
                                            to="/stores/$id"
                                            params={{ id: storeId }}
                                            search={{ variantId }}
                                        />
                                    }
                                >
                                    <Trans>Open the Store</Trans>
                                </TextLink>
                            </PermissionGuard>
                            <StorefrontCheck />
                            <ReturnToVariant variantId={variantId} />
                        </div>
                    </PageBlock>
                ) : null}
            </PageLayout>
        </Page>
    );
}
