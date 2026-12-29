import { CustomFieldsForm } from '@/vdb/components/shared/custom-fields-form.js';
import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import { FieldError } from '@/vdb/components/ui/field.js';
import { Form } from '@/vdb/components/ui/form.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { EmptyState } from '@/vdb/components/ui/state-views.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { getOperationVariablesFields } from '@/vdb/framework/document-introspection/get-document-structure.js';
import {
    applyNullableSelectCustomFieldDefaults,
    createFormSchemaFromFields,
} from '@/vdb/framework/form-engine/form-schema-tools.js';
import {
    convertEmptyStringsToNull,
    getChangedCustomFields,
    pruneToChangedFields,
    transformRelationFields,
} from '@/vdb/framework/form-engine/utils.js';
import { api } from '@/vdb/graphql/api.js';
import { useCustomFieldConfig } from '@/vdb/hooks/use-custom-field-config.js';
import { removeReadonlyAndLocalizedCustomFields } from '@/vdb/lib/utils.js';
import { z, zodResolver } from '@/vdb/lib/zod.js';
import { getUserFacingErrorMessage } from '@/vdb/utils/api-error.js';
import { filterCustomFieldsByScope } from '@/vdb/utils/filter-custom-fields-by-scope.js';
import { getScopeHeaders } from '@/vdb/utils/scope.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { uiConfig } from 'virtual:vendure-ui-config';

import { storeCustomFieldsDocument, updateProductVariantDocument } from '../product-variants.graphql.js';
import { MAX_PLAIN_ROWS } from '../utils/store-rows.js';

import { ShowAllStores } from './show-all-stores.js';
import type { StoreFieldDrafts } from './use-store-field-drafts.js';

interface StoreCustomFieldsStore {
    id: string;
    code: string;
}

/** The custom fields of a variant with a separate value per Store. */
export function useStoreScopedCustomFields() {
    const customFields = useCustomFieldConfig('ProductVariant');
    return useMemo(() => filterCustomFieldsByScope(customFields, 'STORE'), [customFields]);
}

/**
 * The Store-scoped custom fields of the variant, with the values of each Store. The values of a Store
 * load with its row. With many Stores, a row waits until the operator opens it.
 */
export function StoreCustomFields({
    variantId,
    stores,
    drafts,
    disabled,
}: Readonly<{
    variantId: string;
    stores: StoreCustomFieldsStore[];
    drafts: StoreFieldDrafts;
    disabled: boolean;
}>) {
    const { t } = useLingui();
    const storeCodeLabel = useStoreCodeLabel();
    const many = stores.length > MAX_PLAIN_ROWS;
    const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
    const [showAll, setShowAll] = useState(false);
    const visible = many && !showAll ? stores.slice(0, MAX_PLAIN_ROWS) : stores;
    if (!stores.length) {
        // A Store reads and saves only the variants it has, so there is no value to edit yet.
        return <EmptyState size="sm" title={<Trans>No Store has this variant.</Trans>} />;
    }
    return (
        <>
            <fieldset
                className="-ms-(--card-ps) -me-(--card-px) min-w-0"
                disabled={drafts.saving}
                data-testid="store-custom-fields"
            >
                {visible.map(({ id, code }) => {
                    const name = storeCodeLabel(code);
                    const open = !many || opened.has(id);
                    return (
                        <section
                            key={id}
                            aria-label={name}
                            className="grid items-start gap-x-6 gap-y-3 border-t border-border py-3 ps-(--card-ps) pe-(--card-px) first:border-t-0 @xl:grid-cols-[10rem_minmax(0,1fr)]"
                            data-testid={`store-custom-fields-${code}`}
                        >
                            <h3 className="min-h-7 content-center text-style-card-title break-words">
                                {name}
                            </h3>
                            {open ? (
                                <StoreFields
                                    storeId={id}
                                    variantId={variantId}
                                    drafts={drafts.form}
                                    disabled={disabled}
                                />
                            ) : (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="justify-self-start @xl:justify-self-end"
                                    aria-label={t`Show the values of ${name}`}
                                    onClick={() => setOpened(previous => new Set(previous).add(id))}
                                >
                                    <Trans>Show values</Trans>
                                </Button>
                            )}
                        </section>
                    );
                })}
            </fieldset>
            {visible.length < stores.length && (
                <ShowAllStores count={stores.length} onClick={() => setShowAll(true)} />
            )}
        </>
    );
}

interface StoreFieldsProps {
    storeId: string;
    variantId: string;
    drafts: StoreFieldDrafts['form'];
    disabled: boolean;
}

function storeFieldsQueryKey(variantId: string, storeId: string) {
    return ['productVariantStoreCustomFields', variantId, storeId];
}

function StoreFields(props: Readonly<StoreFieldsProps>) {
    const { storeId, variantId } = props;
    const fields = useStoreScopedCustomFields();
    const { data, error, refetch } = useQuery({
        queryKey: storeFieldsQueryKey(variantId, storeId),
        queryFn: async () => {
            const document = addCustomFields(storeCustomFieldsDocument, {
                includeCustomFields: fields.map(field => field.name),
            });
            const headers = getScopeHeaders({ kind: 'STORE', storeId }, uiConfig.api);
            const { productVariant } = await api.query(document, { id: variantId }, headers);
            return (productVariant?.customFields ?? {}) as Record<string, unknown>;
        },
        // The values of another variant are not a placeholder for these.
        placeholderData: undefined,
    });
    if (data) {
        return <StoreFieldsForm {...props} customFields={data} />;
    }
    if (error) {
        return (
            <div className="flex flex-wrap items-center gap-2">
                <FieldError>
                    <Trans>Could not load the values of this Store.</Trans>
                </FieldError>
                <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
                    <Trans>Try again</Trans>
                </Button>
            </div>
        );
    }
    return (
        <div className="space-y-2" aria-hidden="true">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8.5 w-full" />
        </div>
    );
}

/** The `customFields` input of a variant, which the values of a Store are saved with. */
function getCustomFieldsInput() {
    return getOperationVariablesFields(updateProductVariantDocument, 'input').filter(
        field => field.name === 'customFields',
    );
}

function StoreFieldsForm({
    storeId,
    variantId,
    drafts,
    disabled,
    customFields,
}: Readonly<StoreFieldsProps & { customFields: Record<string, unknown> }>) {
    const { t } = useLingui();
    const queryClient = useQueryClient();
    const fields = useStoreScopedCustomFields();
    const inputFields = useMemo(getCustomFieldsInput, []);
    // Every Store has fields of the same name on the page, so the name starts with the Store.
    const name = `store-${storeId}`;
    const resolver = useMemo(
        () => zodResolver(z.object({ [name]: createFormSchemaFromFields(inputFields, fields) })),
        [name, inputFields, fields],
    );
    const values = useMemo(
        () =>
            applyNullableSelectCustomFieldDefaults(
                transformRelationFields(inputFields, { customFields }),
                fields,
            ),
        [customFields, inputFields, fields],
    );
    const form = useForm({
        defaultValues: { [name]: values },
        mode: 'onChange',
        resolver,
    });
    const { isDirty, isValid } = form.formState;
    const [baseline, setBaseline] = useState<Record<string, any>>(values);
    const [failed, setFailed] = useState<string>();
    // Never replace unsaved values with those of a later read.
    useEffect(() => {
        if (!form.formState.isDirty) {
            form.reset({ [name]: values });
            setBaseline(values);
        }
    }, [form, name, values]);

    async function save() {
        const submitted = form.getValues(name);
        const input = pruneToChangedFields(
            removeReadonlyAndLocalizedCustomFields(convertEmptyStringsToNull(submitted, inputFields), fields),
            new Set(['customFields']),
            false,
            getChangedCustomFields(submitted, baseline),
        );
        try {
            const headers = getScopeHeaders({ kind: 'STORE', storeId }, uiConfig.api);
            await api.mutate(updateProductVariantDocument, { input: { id: variantId, ...input } }, headers);
        } catch (error) {
            const message = error instanceof Error ? error.message : t`Unknown error`;
            setFailed(getUserFacingErrorMessage(error) ?? message);
            return false;
        }
        form.reset({ [name]: submitted });
        setBaseline(submitted);
        setFailed(undefined);
        void queryClient.invalidateQueries({ queryKey: storeFieldsQueryKey(variantId, storeId) });
        return true;
    }

    useEffect(() => () => drafts.discard(storeId), [drafts, storeId]);
    useEffect(() => drafts.registerSave(storeId, save));
    useEffect(() => drafts.report(storeId, { isDirty, isValid }), [drafts, storeId, isDirty, isValid]);

    return (
        <div className="min-w-0 space-y-3">
            <Form {...form}>
                <CustomFieldsForm
                    entityType="ProductVariant"
                    control={form.control}
                    formPathPrefix={name}
                    fieldScope="STORE"
                    disabled={disabled}
                />
            </Form>
            {failed && isDirty && (
                <FieldError>
                    <Trans>Not saved. {failed}</Trans>
                </FieldError>
            )}
        </div>
    );
}
