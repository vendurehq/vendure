import { removeReadonlyAndLocalizedCustomFields } from '@/vdb/lib/utils.js';
import type { ZodObject, ZodTypeAny } from '@/vdb/lib/zod.js';
import type { TypedDocumentNode } from '@graphql-typed-document-node/core';
import {
    DefinedInitialDataOptions,
    queryOptions,
    useMutation,
    useQueryClient,
    useSuspenseQuery,
} from '@tanstack/react-query';
import { useParams, useRouter } from '@tanstack/react-router';
import { ResultOf, VariablesOf } from 'gql.tada';
import { DocumentNode } from 'graphql';
import { FormEvent, useMemo } from 'react';
import { UseFormReturn } from 'react-hook-form';

import { NEW_ENTITY_PATH } from '../../constants.js';
import { api } from '../../graphql/api.js';
import { useCustomFieldConfig } from '../../hooks/use-custom-field-config.js';
import { useExtendedDetailQuery } from '../../hooks/use-extended-detail-query.js';
import { useLocalScope } from '../../hooks/use-local-scope.js';
import { useRedirectToListOnNotFound } from '../../hooks/use-redirect-to-list-on-not-found.js';
import { addCustomFields } from '../document-introspection/add-custom-fields.js';
import {
    getEntityName,
    getMutationName,
    getQueryName,
} from '../document-introspection/get-document-structure.js';
import {
    GeneratedFormSubmitMeta,
    useGeneratedForm,
    WithLooseCustomFields,
} from '../form-engine/use-generated-form.js';
import { pruneToChangedFields } from '../form-engine/utils.js';

import { DetailEntityPath } from './page-types.js';

// Utility type to remove null from a type union
type RemoveNull<T> = T extends null ? never : T;

type RemoveNullFields<T> = {
    [K in keyof T]: RemoveNull<T[K]>;
};

const NEW_ENTITY_ID = '__NEW__';

/**
 * @description
 * Options used to configure the result of the `useDetailPage` hook.
 *
 * @docsCategory detail-views
 * @docsPage useDetailPage
 * @since 3.3.0
 */
export interface DetailPageOptions<
    T extends TypedDocumentNode<any, any>,
    C extends TypedDocumentNode<any, any>,
    U extends TypedDocumentNode<any, any>,
    EntityField extends keyof ResultOf<T> = DetailEntityPath<T>,
    VarNameCreate extends keyof VariablesOf<C> = 'input',
    VarNameUpdate extends keyof VariablesOf<U> = 'input',
> {
    /**
     * @description
     * The page id. This is optional, but if provided, it will be used to
     * identify the page when extending the detail page query
     */
    pageId?: string;
    /**
     * @description
     * The query document to fetch the entity.
     */
    queryDocument: T;
    /**
     * @description
     * The field of the query document that contains the entity.
     */
    entityField?: EntityField;
    /**
     * @description
     * The parameters used to identify the entity.
     */
    params: {
        id: string;
    };
    /**
     * @description
     * The entity type name for custom field configuration lookup.
     * Required to filter out readonly custom fields before mutations.
     * If not provided, the function will try to infer it from the query document.
     */
    entityName?: string;
    /**
     * @description
     * The document to create the entity.
     */
    createDocument?: C;
    /**
     * @description
     * The document to update the entity.
     */
    updateDocument?: U;
    /**
     * @description
     * The function to set the values for the update document.
     */
    setValuesForUpdate: (
        entity: NonNullable<ResultOf<T>[EntityField]>,
    ) => WithLooseCustomFields<VariablesOf<U>[VarNameUpdate]>;
    /**
     * @description
     * The function to set the starting values for the create form, e.g. a parent ID from the
     * route params. It receives the path params of the matched route, not the `params` option.
     * It runs again only when the route params change. The starting values count as
     * unsaved changes, so a submit button disabled on `!form.formState.isDirty` is enabled, and leaving
     * the page asks the user to confirm.
     *
     * @example
     * ```ts
     * setValuesForCreate: params => ({ companyId: params.companyId }),
     * ```
     *
     * @since 3.8.0
     */
    setValuesForCreate?: NoInfer<
        (params: Record<string, string>) => WithLooseCustomFields<Partial<VariablesOf<C>[VarNameCreate]>>
    >;
    transformCreateInput?: (input: VariablesOf<C>[VarNameCreate]) => VariablesOf<C>[VarNameCreate];
    /**
     * @description
     * Request headers for the create mutation, for example the scope headers of the Store or
     * Seller which is to own the new entity. Without them, it is sent in the page's scope inside a
     * {@link LocalScopeProvider}, and otherwise in the Dashboard's scope.
     *
     * @since 4.0.0
     */
    createRequestHeaders?: () => HeadersInit | undefined;
    /**
     * @description
     * Adjusts the full set of variables sent to the create mutation, for a create mutation which
     * takes more than the input object, such as `createCustomer(input:, password:)`. Runs after
     * `transformCreateInput`, which has already shaped `variables.input`.
     *
     * @since 3.8.0
     */
    transformCreateVariables?: (variables: VariablesOf<C>) => VariablesOf<C>;
    transformUpdateInput?: (input: VariablesOf<U>[VarNameUpdate]) => VariablesOf<U>[VarNameUpdate];
    /**
     * @description
     * Refines the auto-generated Zod schema for this page's form. Use this to declare the
     * fields the user must actually fill in.
     *
     * The generated schema is derived from the GraphQL input type, which only expresses
     * nullability — and nullability tells you nothing about whether a value is required:
     *
     * - A non-nullable field may still be legitimately empty. `String!` means "not null",
     *   not "not empty", and a non-nullable `ID!` such as `CreateFacetValueInput.facetId`
     *   may be supplied by the page in `transformCreateInput` rather than by the user.
     * - A nullable field may still be required by the server. `CreateChannelInput.
     *   defaultCurrencyCode` is nullable, yet `ChannelService.create` rejects the input
     *   unless it is set.
     *
     * So required-ness is declared per page, here.
     *
     * @example
     * ```ts
     * extendSchema: schema =>
     *     schema.extend({
     *         code: z.string().min(1, { message: t`This field is required` }),
     *     }),
     * ```
     *
     * @since 3.7.0
     */
    extendSchema?: (schema: ZodObject<any>) => ZodTypeAny;
    /**
     * @description
     * By default an update mutation sends only the top-level fields the user actually changed (plus
     * non-nullable fields), and in `customFields` only the changed custom fields, so that an
     * untouched field's stale page-load value cannot silently overwrite a concurrent change made by
     * another admin or via the API. `transformUpdateInput` receives this partial input.
     *
     * This requires an update mutation which is patch-style: an absent field must be left unchanged,
     * and no persisted value may be *derived* from the (now partial) input. All of Vendure's
     * built-in update mutations used by detail pages satisfy this. Set it to `false` to send the
     * full form payload, for example for a custom mutation which treats an absent field as empty.
     *
     * @default true (false before v4.0)
     * @since 3.8.0
     */
    sendOnlyChangedFields?: boolean;
    /**
     * @description
     * The function to call when the update is successful.
     */
    onSuccess?: (entity: ResultOf<C>[keyof ResultOf<C>] | ResultOf<U>[keyof ResultOf<U>]) => void;
    /**
     * @description
     * The function to call when the update is successful.
     */
    onError?: (error: unknown) => void;
}

/**
 * @description
 * The query options of a detail page's entity, which its route loader prefetches and
 * {@link useDetailPage} reads. With a `scope`, such as that of a {@link LocalScopeProvider}, the
 * entity is read in that scope, under a query key which starts with the key without one, so that
 * invalidating that key also invalidates it.
 *
 * @docsCategory detail-views
 * @docsPage useDetailPage
 */
export function getDetailQueryOptions<T, V extends { id: string }>(
    document: TypedDocumentNode<T, V> | DocumentNode,
    variables: V,
    options: Partial<Parameters<typeof queryOptions>[0]> = {},
    scope?: { requestHeaders?: Record<string, string>; queryKey?: string },
): DefinedInitialDataOptions {
    const queryName = getQueryName(document);
    const requestHeaders = scope?.requestHeaders;
    return queryOptions({
        queryKey: ['DetailPage', queryName, variables, ...(scope?.queryKey ? [scope.queryKey] : [])],
        queryFn: () =>
            variables.id === NEW_ENTITY_ID ? null : api.query(document, variables, requestHeaders),
        ...options,
    }) as DefinedInitialDataOptions;
}

/**
 * @description
 * Adds a "customFields" property to the translations if the entity has translations.
 */
export type DetailPageTranslations<
    T extends TypedDocumentNode<any, any>,
    EntityField extends keyof ResultOf<T>,
> = 'translations' extends keyof NonNullable<ResultOf<T>[EntityField]>
    ? Array<NonNullable<ResultOf<T>[EntityField]>['translations'][number] & { customFields?: any }>
    : undefined;

/**
 * @description
 * Adds a "customFields" property to the entity and a "translations" property to the entity.
 */
export type DetailPageEntity<
    T extends TypedDocumentNode<any, any>,
    EntityField extends keyof ResultOf<T>,
> = ResultOf<T>[EntityField] & {
    customFields?: any;
    translations: DetailPageTranslations<T, EntityField>;
};

/**
 * @description
 *
 * @docsCategory detail-views
 * @docsPage useDetailPage
 * @since 3.3.0
 */
export interface UseDetailPageResult<
    T extends TypedDocumentNode<any, any>,
    U extends TypedDocumentNode<any, any>,
    EntityField extends keyof ResultOf<T>,
> {
    form: UseFormReturn<RemoveNullFields<VariablesOf<U>['input']>>;
    submitHandler: (event: FormEvent<HTMLFormElement>) => void;
    entity?: DetailPageEntity<T, EntityField>;
    isPending: boolean;
    refreshEntity: () => void;
    resetForm: () => void;
}

/**
 * @description
 * **Status: Developer Preview**
 *
 * This hook is used to create an entity detail page which can read
 * and update an entity.
 *
 * @example
 * ```ts
 * const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
 *     queryDocument: paymentMethodDetailDocument,
 *     createDocument: createPaymentMethodDocument,
 *     updateDocument: updatePaymentMethodDocument,
 *     setValuesForUpdate: entity => {
 *         return {
 *             id: entity.id,
 *             enabled: entity.enabled,
 *             name: entity.name,
 *             code: entity.code,
 *             description: entity.description,
 *             checker: entity.checker?.code
 *                 ? {
 *                       code: entity.checker?.code,
 *                       arguments: entity.checker?.args,
 *                   }
 *                 : null,
 *             handler: entity.handler?.code
 *                 ? {
 *                       code: entity.handler?.code,
 *                       arguments: entity.handler?.args,
 *                   }
 *                 : null,
 *             translations: entity.translations.map(translation => ({
 *                 id: translation.id,
 *                 languageCode: translation.languageCode,
 *                 name: translation.name,
 *                 description: translation.description,
 *             })),
 *             customFields: entity.customFields,
 *         };
 *     },
 *     transformCreateInput: input => {
 *         return {
 *             ...input,
 *             checker: input.checker?.code ? input.checker : undefined,
 *             handler: input.handler,
 *         };
 *     },
 *     params: { id: params.id },
 *     onSuccess: async data => {
 *         toast.success(i18n.t('Successfully updated payment method'));
 *         resetForm();
 *         if (creatingNewEntity) {
 *             await navigate({ to: `../$id`, params: { id: data.id } });
 *         }
 *     },
 *     onError: err => {
 *         toast.error(i18n.t('Failed to update payment method'), {
 *             description: err instanceof Error ? err.message : 'Unknown error',
 *         });
 *     },
 * });
 * ```
 *
 * @docsCategory detail-views
 * @docsPage useDetailPage
 * @docsWeight 0
 * @since 3.3.0
 */
export function useDetailPage<
    T extends TypedDocumentNode<any, any>,
    C extends TypedDocumentNode<any, any>,
    U extends TypedDocumentNode<any, any>,
    EntityField extends keyof ResultOf<T> = keyof ResultOf<T>,
    VarNameUpdate extends keyof VariablesOf<U> = 'input',
    VarNameCreate extends keyof VariablesOf<C> = 'input',
>(
    options: DetailPageOptions<T, C, U, EntityField, VarNameCreate, VarNameUpdate>,
): UseDetailPageResult<T, U, EntityField> {
    const {
        pageId,
        queryDocument,
        createDocument,
        updateDocument,
        setValuesForUpdate,
        setValuesForCreate,
        transformCreateInput,
        createRequestHeaders,
        transformCreateVariables,
        transformUpdateInput,
        extendSchema,
        sendOnlyChangedFields = true,
        params,
        entityField,
        entityName,
        onSuccess,
        onError,
    } = options;
    const isNew = params.id === NEW_ENTITY_PATH;
    const router = useRouter();
    const queryClient = useQueryClient();
    const returnEntityName = entityName ?? getEntityName(queryDocument);
    const customFieldConfig = useCustomFieldConfig(returnEntityName);
    const extendedDetailQuery = useExtendedDetailQuery(addCustomFields(queryDocument), pageId);
    // Inside a LocalScopeProvider the entity is read and saved in the page's scope
    const localScope = useLocalScope();
    const localHeaders = localScope?.requestHeaders;
    const detailQueryOptions = getDetailQueryOptions(
        extendedDetailQuery,
        { id: isNew ? NEW_ENTITY_ID : params.id },
        {},
        localScope,
    );
    const detailQuery = useSuspenseQuery(detailQueryOptions);
    const entityQueryField = entityField ?? getQueryName(extendedDetailQuery);

    const entity = (detailQuery?.data as any)?.[entityQueryField] as
        | DetailPageEntity<T, EntityField>
        | undefined;

    // Redirect to the list if the entity is no longer found in the active
    // channel (e.g. after a channel switch).
    useRedirectToListOnNotFound(entity, { isFetching: detailQuery.isFetching, skip: isNew });

    const resetForm = () => {
        form.reset(form.getValues());
    };

    const routeParams = useParams({ strict: false });
    // Rerun only when the route params change. Rerunning every render would reset the form
    // whenever the values include something like `new Date()`.
    const startingValues = useMemo(
        () => (isNew ? setValuesForCreate?.(routeParams) : undefined),
        [isNew, routeParams],
    );

    const createMutation = useMutation({
        mutationFn: createDocument
            ? (variables: VariablesOf<C>) =>
                  api.mutate(createDocument, variables, createRequestHeaders?.() ?? localHeaders)
            : undefined,
        onSuccess: data => {
            if (createDocument) {
                const createMutationName = getMutationName(createDocument);
                onSuccess?.((data as any)[createMutationName]);
            }
        },
        onError,
    });

    const updateMutation = useMutation({
        mutationFn: updateDocument
            ? (variables: VariablesOf<U>) => api.mutate(updateDocument, variables, localHeaders)
            : undefined,
        onSuccess: async data => {
            if (updateDocument) {
                const updateMutationName = getMutationName(updateDocument);
                onSuccess?.((data as any)[updateMutationName]);
                await queryClient.invalidateQueries({ queryKey: detailQueryOptions.queryKey });
                void router.invalidate();
            }
        },
        onError,
    });

    const document = isNew ? (createDocument ?? updateDocument) : updateDocument;
    const { form, submitHandler } = useGeneratedForm({
        document,
        varName: 'input' as VarNameCreate,
        entity,
        customFieldConfig,
        extendSchema,
        setValues: setValuesForUpdate,
        startingValues,
        onSubmit(values: any, meta?: GeneratedFormSubmitMeta) {
            const filteredValues = removeReadonlyAndLocalizedCustomFields(values, customFieldConfig || []);

            if (isNew) {
                const finalInput = transformCreateInput?.(filteredValues) ?? filteredValues;
                const variables = { input: finalInput } as VariablesOf<C>;
                createMutation.mutate(transformCreateVariables?.(variables) ?? variables);
            } else {
                // Unless the page opts out via `sendOnlyChangedFields: false`, send only the fields the
                // user actually changed (plus non-nullable fields, which `changedFields` always
                // includes), so an untouched field's stale value cannot overwrite a concurrent edit.
                // The custom fields are narrowed too: the server refuses an update of a shared record
                // by the staff of a Store if it holds anything but the custom fields of their Store.
                const prunedValues = pruneToChangedFields(
                    filteredValues,
                    meta?.changedFields,
                    !sendOnlyChangedFields,
                    meta?.changedCustomFields,
                );
                const finalInput = transformUpdateInput?.(prunedValues) ?? prunedValues;
                updateMutation.mutate({ input: finalInput } as VariablesOf<U>);
            }
        },
    });

    // A kind of ridiculous workaround to ensure that the `isDirty` and `isValid` properties
    // are always up-to-date when used by the consuming component. This seems to be necessary
    // due to the way that `react-hook-form` uses a Proxy object for the form state.
    // See https://react-hook-form.com/docs/useform/formstate
    // noinspection JSUnusedLocalSymbols
    const { isDirty, isValid } = form.formState;

    return {
        form: form as any,
        submitHandler,
        entity,
        isPending: updateMutation.isPending || detailQuery?.isPending,
        refreshEntity: detailQuery.refetch,
        resetForm,
    };
}
