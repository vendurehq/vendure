import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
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
import { dropUnchangedTranslationRows } from '@/vdb/framework/page/strip-unchanged-translations.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import type { UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import { SellerListingsBlock } from './components/seller-listings-block.js';
import { createSellerDocument, sellerDetailDocument, updateSellerDocument } from './sellers.graphql.js';

const pageId = 'seller-detail';

export const Route = createFileRoute('/_authenticated/_sellers/sellers_/$id')({
    component: SellerDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'main-form' },
                { column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'Seller' },
                { column: 'main', blockId: 'seller-listings', content: 'list', rows: 3, title: true },
            ],
        },
    },
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: sellerDetailDocument,
        breadcrumb: (isNew, entity) => [
            { path: '/sellers', label: <Trans>Sellers</Trans> },
            isNew ? <Trans>New seller</Trans> : entity?.name,
        ],
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function SellerDetailPage() {
    const params = Route.useParams();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { hasPermissions } = usePermissions();
    const canReadListings = hasPermissions(['ReadProduct', 'ReadCatalog']);
    const { t } = useLingui();

    const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
        pageId,
        queryDocument: sellerDetailDocument,
        createDocument: createSellerDocument,
        updateDocument: updateSellerDocument,
        // The page doesn't edit the tax origin. The create form seeds a list input with one blank
        // entry, which would name no Market, and an empty list leaves the origins unchanged.
        transformCreateInput: values => ({ ...values, countryCode: undefined, taxOrigins: undefined }),
        transformUpdateInput: dropUnchangedTranslationRows((): UseFormReturn<any> => form),
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                name: entity.name,
                translations: entity.translations,
                customFields: entity.customFields,
                taxOrigins: [],
            };
        },
        params: { id: params.id },
        onSuccess: async data => {
            toast(creatingNewEntity ? t`Successfully created seller` : t`Successfully updated seller`);
            form.reset(form.getValues());
            if (creatingNewEntity) {
                await navigate({ to: `../$id`, params: { id: data.id } });
            }
        },
        onError: err => {
            toast(creatingNewEntity ? t`Failed to create seller` : t`Failed to update seller`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{creatingNewEntity ? <Trans>New seller</Trans> : (entity?.name ?? '')}</PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="save-button" requiresPermission={['UpdateSeller']}>
                    <Button
                        type="submit"
                        disabled={!form.formState.isDirty || !form.formState.isValid || isPending}
                    >
                        {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                <PageBlock column="main" blockId="main-form">
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="name"
                            label={<Trans>Name</Trans>}
                            render={({ field }) => <Input placeholder="" {...field} />}
                        />
                    </DetailFormGrid>
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="Seller" control={form.control} />
                {!creatingNewEntity && entity && canReadListings ? (
                    <PageBlock column="main" blockId="seller-listings" title={<Trans>Listings</Trans>}>
                        <SellerListingsBlock sellerId={entity.id} />
                    </PageBlock>
                ) : null}
            </PageLayout>
        </Page>
    );
}
