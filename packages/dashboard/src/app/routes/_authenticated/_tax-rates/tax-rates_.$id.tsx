import { NumberInput } from '@/vdb/components/data-input/number-input.js';
import { CountryIdSelector } from '@/vdb/components/shared/country-id-selector.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { TaxCategorySelector } from '@/vdb/components/shared/tax-category-selector.js';
import { ZoneSelector } from '@/vdb/components/shared/zone-selector.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Field, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { Switch } from '@/vdb/components/ui/switch.js';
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
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { z } from '@/vdb/lib/zod.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { toast } from 'sonner';

import { NewEntityOwnerPicker } from '../../../common/owner/new-entity-owner-picker.js';
import { NewEntityOwner, useNewEntityOwner } from '../../../common/owner/use-new-entity-owner.js';
import { getStoreSearchScope, validateStoreSearch } from '../../../common/store-search.js';
import { RoleOwnerKind } from '../_roles/utils/role-owner.js';

import { createTaxRateDocument, taxRateDetailDocument, updateTaxRateDocument } from './tax-rates.graphql.js';

const pageId = 'tax-rate-detail';

/** A TaxRate is shared or owned by a Store. */
const OWNER_KINDS: readonly RoleOwnerKind[] = ['GLOBAL', 'STORE'];

type TargetType = 'zone' | 'country';

export const Route = createFileRoute('/_authenticated/_tax-rates/tax-rates_/$id')({
    component: TaxRateDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'side', blockId: 'enabled', content: 'list', rows: 2 },
                { column: 'main', blockId: 'main-form', rows: 2 },
                { column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'TaxRate' },
            ],
        },
    },
    // A record created in another Store than the Dashboard's opens with that Store
    validateSearch: validateStoreSearch,
    loaderDeps: ({ search }) => ({ store: search.store }),
    loader: detailPageRouteLoader({
        pageId,
        localScope: location => getStoreSearchScope(validateStoreSearch(location.search).store),
        queryDocument: taxRateDetailDocument,
        breadcrumb(isNew, entity) {
            return [
                { path: '/tax-rates', label: <Trans>Tax Rates</Trans> },
                isNew ? <Trans>New tax rate</Trans> : entity?.name,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function TaxRateDetailPage() {
    const params = Route.useParams();
    const { store } = Route.useSearch();
    const newOwner = useNewEntityOwner({
        kinds: OWNER_KINDS,
        isNew: params.id === NEW_ENTITY_PATH,
        store,
    });
    return (
        <LocalScopeProvider scope={newOwner.pageScope}>
            <TaxRateDetail newOwner={newOwner} />
        </LocalScopeProvider>
    );
}

function TaxRateDetail({ newOwner }: Readonly<{ newOwner: NewEntityOwner }>) {
    const params = Route.useParams();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();
    // The target type follows the saved entity until the user picks one.
    const [pickedTargetType, setPickedTargetType] = useState<TargetType | undefined>();

    const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
        pageId,
        queryDocument: taxRateDetailDocument,
        createDocument: createTaxRateDocument,
        // The owner picked on the page. Without one, the server uses the context's: shared in the
        // global scope, else the active Store
        transformCreateInput: values => ({ ...values, owner: newOwner.ownerInput }),
        updateDocument: updateTaxRateDocument,
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                name: entity.name,
                value: entity.value,
                enabled: entity.enabled,
                categoryId: entity.category.id,
                zoneId: entity.zone?.id,
                regionId: entity.region?.id,
                customerGroupId: entity.customerGroup?.id,
                customFields: entity.customFields,
            };
        },
        params: { id: params.id },
        // A rate needs a zone or a country. Only the field of the chosen target type is shown,
        // so the error is set on both.
        extendSchema: schema =>
            schema.superRefine((values, issues) => {
                if (!values.zoneId && !values.regionId) {
                    for (const path of ['zoneId', 'regionId']) {
                        issues.addIssue({
                            code: z.ZodIssueCode.custom,
                            path: [path],
                            message: t`Select a zone or a country`,
                        });
                    }
                }
            }),
        onSuccess: async data => {
            toast.success(
                creatingNewEntity ? t`Successfully created tax rate` : t`Successfully updated tax rate`,
            );
            resetForm();
            setPickedTargetType(undefined);
            if (creatingNewEntity) {
                await navigate({ to: `../$id`, params: { id: data.id }, search: newOwner.createdSearch });
            }
        },
        onError: err => {
            toast.error(creatingNewEntity ? t`Failed to create tax rate` : t`Failed to update tax rate`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });

    const targetType: TargetType = pickedTargetType ?? (entity?.region ? 'country' : 'zone');
    const targetTypeItems = { zone: t`Zone`, country: t`Country` };

    const changeTargetType = (type: TargetType) => {
        setPickedTargetType(type);
        // A rate has exactly one target, so clear the other one.
        form.setValue('zoneId', undefined, { shouldDirty: true, shouldValidate: true });
        form.setValue('regionId', undefined, { shouldDirty: true, shouldValidate: true });
    };

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{creatingNewEntity ? <Trans>New tax rate</Trans> : (entity?.name ?? '')}</PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="save-button" requiresPermission={['UpdateTaxRate']}>
                    <Button
                        type="submit"
                        disabled={
                            !form.formState.isDirty ||
                            !form.formState.isValid ||
                            isPending ||
                            !newOwner.isComplete
                        }
                    >
                        {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                {newOwner.canPickOwner && (
                    <PageBlock column="side" blockId="owner" title={<Trans>Owner</Trans>}>
                        <NewEntityOwnerPicker newOwner={newOwner} />
                    </PageBlock>
                )}
                <PageBlock column="side" blockId="enabled">
                    <FormFieldWrapper
                        control={form.control}
                        name="enabled"
                        label={<Trans>Enabled</Trans>}
                        render={({ field }) => (
                            <Switch checked={field.value} onCheckedChange={field.onChange} />
                        )}
                    />
                </PageBlock>
                <PageBlock column="main" blockId="main-form">
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="name"
                            label={<Trans>Name</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="value"
                            label={<Trans>Rate</Trans>}
                            render={({ field }) => (
                                <NumberInput {...field} value={field.value} min={0} step={0.01} suffix="%" />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="categoryId"
                            label={<Trans>Tax category</Trans>}
                            render={({ field }) => (
                                <TaxCategorySelector value={field.value} onChange={field.onChange} />
                            )}
                        />
                        <Field>
                            <FieldLabel>
                                <Trans>Applies to</Trans>
                            </FieldLabel>
                            <Select
                                items={targetTypeItems}
                                value={targetType}
                                onValueChange={value => value && changeTargetType(value as TargetType)}
                            >
                                <SelectTrigger>
                                    <SelectValue>{(val: TargetType) => targetTypeItems[val]}</SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="zone">
                                        <Trans>Zone</Trans>
                                    </SelectItem>
                                    <SelectItem value="country">
                                        <Trans>Country</Trans>
                                    </SelectItem>
                                </SelectContent>
                            </Select>
                        </Field>
                        {targetType === 'zone' ? (
                            <FormFieldWrapper
                                control={form.control}
                                name="zoneId"
                                label={<Trans>Zone</Trans>}
                                render={({ field }) => (
                                    <ZoneSelector
                                        value={field.value ?? undefined}
                                        onChange={field.onChange}
                                    />
                                )}
                            />
                        ) : (
                            <FormFieldWrapper
                                control={form.control}
                                name="regionId"
                                label={<Trans>Country</Trans>}
                                render={({ field }) => (
                                    <CountryIdSelector
                                        value={field.value ?? undefined}
                                        onChange={field.onChange}
                                    />
                                )}
                            />
                        )}
                    </DetailFormGrid>
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="TaxRate" control={form.control} />
            </PageLayout>
        </Page>
    );
}
