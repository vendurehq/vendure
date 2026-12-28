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

import type { MyRouterContext } from '../../__root.js';

import { CustomerPoolStores } from './components/customer-pool-stores.js';
import {
    canReadCustomerPools,
    CUSTOMER_POOL_SCOPE,
    CustomerPoolsGlobalScope,
} from './components/customer-pools-global-scope.js';
import { customerPoolDetailDocument } from './customer-pools.graphql.js';
import { CUSTOMER_POOL_DETAIL_PAGE_ID, useCustomerPoolDetail } from './hooks/use-customer-pool-detail.js';

// A literal, so the skeleton check can read it; the type keeps it equal to the hook's
const pageId: typeof CUSTOMER_POOL_DETAIL_PAGE_ID = 'customer-pool-detail';

const loadCustomerPool = detailPageRouteLoader({
    pageId,
    localScope: () => CUSTOMER_POOL_SCOPE,
    queryDocument: customerPoolDetailDocument,
    breadcrumb(isNew, entity) {
        return [
            { path: '/customer-pools', label: <Trans>Customer pools</Trans> },
            isNew ? <Trans>New customer pool</Trans> : entity?.code,
        ];
    },
});

/**
 * Loads the pool for an administrator who can read it. The server refuses it to anyone else, who
 * gets the page's note, so the loader doesn't ask and gives the breadcrumb only.
 */
const loadCustomerPoolPage: typeof loadCustomerPool = async args => {
    const { auth } = args.context as MyRouterContext;
    return canReadCustomerPools(auth?.scopes)
        ? loadCustomerPool(args)
        : { breadcrumb: [{ path: '/customer-pools', label: <Trans>Customer pools</Trans> }] };
};

export const Route = createFileRoute('/_authenticated/_customer-pools/customer-pools_/$id')({
    component: () => (
        <CustomerPoolsGlobalScope>
            <CustomerPoolDetailPage />
        </CustomerPoolsGlobalScope>
    ),
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'main-form', rows: 1 },
                { column: 'main', blockId: 'stores', content: 'list', rows: 2, title: true },
            ],
        },
    },
    loader: loadCustomerPoolPage,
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
                    <PageBlock column="main" blockId="stores" title={<Trans>Stores</Trans>}>
                        <CustomerPoolStores poolId={entity.id} />
                    </PageBlock>
                ) : null}
            </PageLayout>
        </Page>
    );
}
