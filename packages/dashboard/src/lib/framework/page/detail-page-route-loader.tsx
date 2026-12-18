import { PageBreadcrumb } from '@/vdb/components/layout/generated-breadcrumbs.js';
import { loadLocalScope } from '@/vdb/components/shared/local-scope-provider.js';
import { NotFoundError } from '@/vdb/components/shared/not-found-error.js';
import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { extendDetailFormQuery } from '@/vdb/framework/document-extension/extend-detail-form-query.js';
import { UserScopes } from '@/vdb/utils/permissions-in-store.js';
import { DashboardScope, getScopeCoverage } from '@/vdb/utils/scope.js';
import { TypedDocumentNode } from '@graphql-typed-document-node/core';
import { FileBaseRouteOptions, ParsedLocation } from '@tanstack/react-router';

import { addCustomFields } from '../document-introspection/add-custom-fields.js';
import { getQueryName, getQueryTypeFieldInfo } from '../document-introspection/get-document-structure.js';

import { DetailEntity } from './page-types.js';
import { getDetailQueryOptions } from './use-detail-page.js';

export interface DetailPageRouteLoaderConfig<T extends TypedDocumentNode<any, any>> {
    /**
     * @description
     * The pageId is used to ensure any detail form extensions (such as extensions to
     * the detail query document) get correctly applied at the route loader level.
     */
    pageId?: string;
    queryDocument: T | (() => T);
    breadcrumb: (
        isNew: boolean,
        entity: DetailEntity<T>,
        location: ParsedLocation,
    ) => Array<PageBreadcrumb | undefined>;
    /**
     * @description
     * The scope of a page which wraps its detail form in a {@link LocalScopeProvider}, read from
     * the route, such as its `store` search param. Give the provider the same scope: the loader
     * then prefetches the entity in that scope, under the query key which the page reads.
     * `scopes` are the signed-in administrator's role assignments, for a scope which depends on
     * their permissions.
     *
     * @since 4.0.0
     */
    localScope?: (location: ParsedLocation, scopes: UserScopes | undefined) => DashboardScope | undefined;
}

export function detailPageRouteLoader<T extends TypedDocumentNode<any, any>>({
    pageId,
    queryDocument,
    breadcrumb,
    localScope,
}: DetailPageRouteLoaderConfig<T>) {
    const loader: FileBaseRouteOptions<any, any, any>['loader'] = async ({
        context,
        params,
        location,
    }: {
        context: any;
        params: any;
        location: ParsedLocation;
    }) => {
        const resolvedQueryDocument = typeof queryDocument === 'function' ? queryDocument() : queryDocument;

        if (!params.id) {
            throw new Error('ID param is required');
        }
        const isNew = params.id === NEW_ENTITY_PATH;
        const { extendedQuery: extendedQueryDocument } = extendDetailFormQuery(
            addCustomFields(resolvedQueryDocument),
            pageId,
        );
        // The same scope as the page's LocalScopeProvider, without what the server refuses, such as
        // a deleted Store. The role assignments are those of the signed-in administrator, which
        // the _authenticated route requires.
        const scopeRequest = await loadLocalScope(
            context.queryClient,
            localScope?.(location, context.auth?.scopes),
            getScopeCoverage(context.auth?.scopes),
            !!context.auth?.isAuthenticated,
        );
        const result = isNew
            ? null
            : await context.queryClient.ensureQueryData(
                  getDetailQueryOptions(extendedQueryDocument, { id: params.id }, {}, scopeRequest),
              );

        const entityField = getQueryName(resolvedQueryDocument);
        const entityName = getQueryTypeFieldInfo(resolvedQueryDocument)?.type;

        if (!isNew && !result[entityField]) {
            throw new NotFoundError(`${entityName} with the ID ${params.id} was not found`);
        }
        return {
            breadcrumb: breadcrumb(isNew, result?.[entityField], location),
        };
    };
    return loader;
}
