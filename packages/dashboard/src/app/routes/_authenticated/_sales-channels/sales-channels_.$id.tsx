import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { MultiSelect } from '@/vdb/components/shared/multi-select.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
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
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';

import { CatalogItemLists } from '../../../common/catalog-item-lists/catalog-item-lists.js';
import { EnumSelect } from '../../../common/enum-select.js';
import { StockLocationMultiSelector } from '../../../common/relation-multi-selectors.js';
import { useSettingsStore, validateStoreIdSearch } from '../../../common/settings-store/settings-store.js';
import { StorePicker } from '../../../common/settings-store/store-picker.js';

import { SALES_CHANNEL_DETAIL_PAGE_ID, useSalesChannelDetail } from './hooks/use-sales-channel-detail.js';
import { salesChannelDetailDocument } from './sales-channels.graphql.js';

// A literal, so the skeleton check can read it; the type keeps it equal to the hook's
const pageId: typeof SALES_CHANNEL_DETAIL_PAGE_ID = 'sales-channel-detail';

export const Route = createFileRoute('/_authenticated/_sales-channels/sales-channels_/$id')({
    component: SalesChannelDetailPage,
    // The Store of a new SalesChannel, when it is not the active Store
    validateSearch: validateStoreIdSearch,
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
                    blockId: 'sales-channel-assortment',
                    content: 'list',
                    rows: 2,
                    title: true,
                },
                { column: 'side', blockId: 'sales-channel-store', content: 'list', rows: 1, title: true },
            ],
        },
    },
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: salesChannelDetailDocument,
        breadcrumb(isNew, entity) {
            return [
                { path: '/sales-channels', label: <Trans>Sales channels</Trans> },
                isNew ? <Trans>New sales channel</Trans> : entity?.code,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function SalesChannelDetailPage() {
    const params = Route.useParams();
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    const settingsStore = useSettingsStore(search.storeId);
    const { t } = useLingui();
    const {
        form,
        submitHandler,
        entity,
        isPending,
        creatingNewEntity,
        storeId,
        marketOptions,
        canUpdate,
        assortmentLists,
    } = useSalesChannelDetail(params.id, settingsStore.storeId);

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>
                {creatingNewEntity ? <Trans>New sales channel</Trans> : (entity?.code ?? '')}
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
                                    Shop API requests send it to name the sales channel. A random token is
                                    generated when it is left empty.
                                </Trans>
                            }
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="allowedMarketIds"
                            label={<Trans>Allowed markets</Trans>}
                            description={<Trans>None means every Market of the Store.</Trans>}
                            render={({ field }) => (
                                <MultiSelect
                                    value={field.value ?? []}
                                    onChange={field.onChange}
                                    multiple={true}
                                    items={marketOptions}
                                />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="defaultMarketId"
                            label={<Trans>Default market</Trans>}
                            description={
                                <Trans>
                                    The Market of requests which name none. One of the allowed markets.
                                </Trans>
                            }
                            render={({ field }) => (
                                <MultiSelect
                                    value={field.value ?? ''}
                                    onChange={field.onChange}
                                    multiple={false}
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
                                    value={field.value}
                                    onChange={field.onChange}
                                />
                            )}
                        />
                    </DetailFormGrid>
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="SalesChannel" control={form.control} />
                {entity ? (
                    <PageBlock
                        column="main"
                        blockId="sales-channel-assortment"
                        title={<Trans>Assortment list</Trans>}
                    >
                        <CatalogItemLists
                            {...assortmentLists}
                            canUpdate={canUpdate}
                            description={
                                entity.assortment === 'ONLY' ? (
                                    <Trans>The sales channel offers only these products and variants.</Trans>
                                ) : (
                                    <Trans>
                                        The sales channel offers everything the Store sells except these.
                                    </Trans>
                                )
                            }
                        />
                    </PageBlock>
                ) : null}
                {creatingNewEntity && settingsStore.needsStore ? (
                    <PageBlock column="side" blockId="sales-channel-store" title={<Trans>Store</Trans>}>
                        <StorePicker
                            value={settingsStore.storeId}
                            onChange={id => navigate({ to: '.', search: { storeId: id } })}
                        />
                    </PageBlock>
                ) : storeId ? (
                    <PageBlock column="side" blockId="sales-channel-store" title={<Trans>Store</Trans>}>
                        <TextLink
                            render={<Link to="/stores/$id" params={{ id: storeId }} />}
                            className="text-sm"
                        >
                            <Trans>Open the Store</Trans>
                        </TextLink>
                    </PageBlock>
                ) : null}
            </PageLayout>
        </Page>
    );
}
