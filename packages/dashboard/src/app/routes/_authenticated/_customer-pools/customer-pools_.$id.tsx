import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import {
    DetailFormGrid,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { detailPageRouteLoader } from '@/vdb/framework/page/detail-page-route-loader.js';
import { Trans } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';

import { CustomerPoolStores } from './components/customer-pool-stores.js';
import { CUSTOMER_POOL_SCOPE, GlobalScopeOnly } from './components/global-scope-only.js';
import { customerPoolDetailDocument } from './customer-pools.graphql.js';
import { CUSTOMER_POOL_DETAIL_PAGE_ID, useCustomerPoolDetail } from './hooks/use-customer-pool-detail.js';

const pageId = CUSTOMER_POOL_DETAIL_PAGE_ID;

export const Route = createFileRoute('/_authenticated/_customer-pools/customer-pools_/$id')({
    component: () => (
        <GlobalScopeOnly>
            <CustomerPoolDetailPage />
        </GlobalScopeOnly>
    ),
    loader: detailPageRouteLoader({
        pageId,
        localScope: () => CUSTOMER_POOL_SCOPE,
        queryDocument: customerPoolDetailDocument,
        breadcrumb(isNew, entity) {
            return [
                { path: '/customer-pools', label: <Trans>Customer pools</Trans> },
                isNew ? <Trans>New customer pool</Trans> : entity?.code,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function CustomerPoolDetailPage() {
    const params = Route.useParams();
    const { form, submitHandler, entity, isPending, creatingNewEntity } = useCustomerPoolDetail(params.id);

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>
                {creatingNewEntity ? <Trans>New customer pool</Trans> : (entity?.code ?? '')}
            </PageTitle>
            <PageActionBar>
                <ActionBarItem
                    itemId="save-button"
                    requiresPermission={creatingNewEntity ? ['CreateCustomerPool'] : ['UpdateCustomerPool']}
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
                    </DetailFormGrid>
                </PageBlock>
                {entity ? (
                    <PageBlock column="main" blockId="customer-pool-stores" title={<Trans>Stores</Trans>}>
                        <CustomerPoolStores poolId={entity.id} />
                    </PageBlock>
                ) : null}
            </PageLayout>
        </Page>
    );
}
