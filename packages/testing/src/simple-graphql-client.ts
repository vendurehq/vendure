import { TypedDocumentNode } from '@graphql-typed-document-node/core';
import {
    DEFAULT_CHANNEL_TOKEN_KEY,
    DEFAULT_MARKET_CODE_KEY,
    DEFAULT_SALES_CHANNEL_TOKEN_KEY,
    DEFAULT_SELLER_HEADER_KEY,
    DEFAULT_STORE_HEADER_KEY,
    SUPER_ADMIN_USER_IDENTIFIER,
    SUPER_ADMIN_USER_PASSWORD,
} from '@vendure/common/lib/shared-constants';
import { VendureConfig } from '@vendure/core';
import fs from 'fs';
import { DocumentNode } from 'graphql';
import gql from 'graphql-tag';
import { print } from 'graphql/language/printer';
import mime from 'mime-types';
import { stringify } from 'querystring';

import { QueryParams } from './types';
import { createUploadPostData } from './utils/create-upload-post-data';

const LOGIN = gql`
    mutation ($username: String!, $password: String!) {
        login(username: $username, password: $password) {
            ... on CurrentUser {
                id
                identifier
                scopes {
                    global
                    stores {
                        storeId
                        permissions
                    }
                    sellers {
                        sellerId
                        permissions
                    }
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;

/* eslint-disable no-console */
/**
 * @description
 * A minimalistic GraphQL client for populating and querying test data.
 *
 * @docsCategory testing
 */
export class SimpleGraphQLClient {
    private authToken: string;
    private salesChannelToken: string | null = null;
    private autoScopedStore = false;
    private headers: { [key: string]: any } = {
        'Apollo-Require-Preflight': 'true',
    };

    /**
     * @param apiUrl The URL of the GraphQL API. A function is called for each request, so the URL
     * can contain a port that is only known after the server starts to listen. The function form
     * is available since 4.0.0.
     */
    constructor(
        private vendureConfig: Required<VendureConfig>,
        private apiUrl: string | (() => string) = '',
    ) {}

    /**
     * @description
     * Sets the authToken to be used in each GraphQL request.
     */
    setAuthToken(token: string) {
        this.authToken = token;
        this.headers.Authorization = `Bearer ${this.authToken}`;
    }

    /**
     * @description
     * Sets the token of the SalesChannel to be named in each GraphQL request. It is sent in the
     * SalesChannel token header (`apiOptions.salesChannelTokenKey`). `null` stops sending the
     * header.
     *
     * @since 4.0.0
     */
    setSalesChannelToken(token: string | null) {
        if (this.autoScopedStore) {
            this.setStoreHeader(undefined);
        }
        this.salesChannelToken = token;
        this.setHeader(
            this.vendureConfig.apiOptions.salesChannelTokenKey ?? DEFAULT_SALES_CHANNEL_TOKEN_KEY,
            token,
        );
    }

    /**
     * @description
     * Sets the SalesChannel token. It sends the same header as
     * {@link SimpleGraphQLClient.setSalesChannelToken}.
     *
     * @deprecated Use `setSalesChannelToken()`. This alias is removed in a later major version.
     */
    setChannelToken(token: string | null) {
        this.setSalesChannelToken(token);
    }

    /**
     * @description
     * Sets the code of the Market which each subsequent request names in the Market header
     * (`apiOptions.marketCodeKey`), or stops sending the header when passed `null`.
     *
     * @since 4.0.0
     */
    setMarketCode(code: string | null) {
        this.setHeader(this.vendureConfig.apiOptions.marketCodeKey ?? DEFAULT_MARKET_CODE_KEY, code);
    }

    /**
     * @description
     * Sets the id of the Store which each subsequent Admin API request names in the Store header
     * (`apiOptions.storeHeaderKey`), or stops sending the header when passed `undefined`.
     *
     * @since 4.0.0
     */
    setStoreHeader(storeId: string | undefined) {
        this.autoScopedStore = false;
        this.setHeader(
            this.vendureConfig.apiOptions.storeHeaderKey ?? DEFAULT_STORE_HEADER_KEY,
            storeId ?? null,
        );
    }

    /**
     * @description
     * Sets the id of the Seller which each subsequent Admin API request names in the Seller header
     * (`apiOptions.sellerHeaderKey`), or stops sending the header when passed `undefined`.
     *
     * @since 4.0.0
     */
    setSellerHeader(sellerId: string | undefined) {
        this.setHeader(
            this.vendureConfig.apiOptions.sellerHeaderKey ?? DEFAULT_SELLER_HEADER_KEY,
            sellerId ?? null,
        );
    }

    /**
     * @description
     * Returns the Market code set by {@link SimpleGraphQLClient.setMarketCode}, if any.
     *
     * @since 4.0.0
     */
    getMarketCode(): string | null {
        return this.headers[this.vendureConfig.apiOptions.marketCodeKey ?? DEFAULT_MARKET_CODE_KEY] ?? null;
    }

    /**
     * @description
     * Returns the Store id set by {@link SimpleGraphQLClient.setStoreHeader}, if any.
     *
     * @since 4.0.0
     */
    getStoreHeader(): string | undefined {
        return this.headers[this.vendureConfig.apiOptions.storeHeaderKey ?? DEFAULT_STORE_HEADER_KEY];
    }

    /**
     * @description
     * Returns the Seller id set by {@link SimpleGraphQLClient.setSellerHeader}, if any.
     *
     * @since 4.0.0
     */
    getSellerHeader(): string | undefined {
        return this.headers[this.vendureConfig.apiOptions.sellerHeaderKey ?? DEFAULT_SELLER_HEADER_KEY];
    }

    /**
     * @description
     * Returns the SalesChannel token set by {@link SimpleGraphQLClient.setSalesChannelToken}, if any.
     *
     * @since 4.0.0
     */
    getSalesChannelToken(): string | null {
        return this.salesChannelToken;
    }

    /**
     * @description
     * Sets an arbitrary header to be sent with each subsequent request, or removes it when passed
     * `null`. Useful for headers the server reads directly, such as `Accept-Language`.
     *
     * @since 3.8.0
     */
    setHeader(key: string, value: string | null) {
        if (value === null) {
            delete this.headers[key];
        } else {
            this.headers[key] = value;
        }
    }

    /**
     * @description
     * Returns the authToken currently being used.
     */
    getAuthToken(): string {
        return this.authToken;
    }

    /**
     * @description
     * Performs both query and mutation operations.
     */
    async query<T = any, V extends Record<string, any> = Record<string, any>>(
        query: DocumentNode | TypedDocumentNode<T, V>,
        variables?: V,
        queryParams?: QueryParams,
    ): Promise<T> {
        const response = await this.makeGraphQlRequest(query, variables, queryParams);
        const result = await this.getResult(response);

        if (response.ok && !result.errors && result.data) {
            return result.data;
        } else {
            const errorResult = typeof result === 'string' ? { error: result } : result;
            throw new ClientError(
                { ...errorResult, status: response.status },
                { query: print(query), variables },
            );
        }
    }

    /**
     * @description
     * Performs a raw HTTP request to the given URL, but also includes the authToken & SalesChannel token
     * headers if they have been set. Useful for testing non-GraphQL endpoints, e.g. for plugins
     * which make use of REST controllers.
     */
    async fetch(url: string, options: RequestInit = {}): Promise<Response> {
        const headers = { 'Content-Type': 'application/json', ...this.headers, ...options.headers };

        const response = await fetch(url, {
            ...options,
            headers,
        });
        const authToken = response.headers.get(this.vendureConfig.authOptions.authTokenHeaderKey || '');
        if (authToken != null) {
            this.setAuthToken(authToken);
        }
        return response;
    }

    /**
     * @description
     * Performs a query or mutation and returns the resulting status code.
     */
    async queryStatus<T = any, V extends Record<string, any> = Record<string, any>>(
        query: DocumentNode,
        variables?: V,
    ): Promise<number> {
        const response = await this.makeGraphQlRequest(query, variables);
        return response.status;
    }

    /**
     * @description
     * Attempts to log in with the specified credentials.
     */
    async asUserWithCredentials(username: string, password: string) {
        // first log out as the current user
        if (this.authToken) {
            if (this.autoScopedStore) {
                this.setStoreHeader(undefined);
            }
            await this.logoutForUserSwitch();
        }
        const result = await this.query(LOGIN, { username, password });
        const scopes = result.login?.scopes;
        if (
            scopes &&
            scopes.global.length === 0 &&
            scopes.stores.length === 1 &&
            scopes.sellers.length === 0 &&
            this.getStoreHeader() === undefined &&
            this.salesChannelToken === null
        ) {
            this.setStoreHeader(scopes.stores[0].storeId);
            this.autoScopedStore = true;
        }
        return result.login;
    }

    /**
     * @description
     * Logs in as the SuperAdmin user.
     */
    async asSuperAdmin() {
        const { superadminCredentials } = this.vendureConfig.authOptions;
        await this.asUserWithCredentials(
            superadminCredentials?.identifier ?? SUPER_ADMIN_USER_IDENTIFIER,
            superadminCredentials?.password ?? SUPER_ADMIN_USER_PASSWORD,
        );
    }

    /**
     * @description
     * Logs out so that the client is then treated as an anonymous user.
     */
    async asAnonymousUser() {
        if (this.autoScopedStore) {
            this.setStoreHeader(undefined);
        }
        await this.logoutForUserSwitch();
    }

    /**
     * Runs the logout mutation; if a test already switched scope headers/tokens to a Store the
     * outgoing user does not cover, retries logout without those headers and restores them.
     */
    private async logoutForUserSwitch() {
        const logoutMutation = gql`
            mutation {
                logout {
                    success
                }
            }
        `;
        try {
            await this.query(logoutMutation);
        } catch (e: unknown) {
            const isForbidden =
                e instanceof ClientError &&
                Array.isArray(e.response?.errors) &&
                e.response.errors.some((err: any) => err?.extensions?.code === 'FORBIDDEN');
            if (!isForbidden) {
                throw e;
            }
            const keys = [
                this.vendureConfig.apiOptions.salesChannelTokenKey ?? DEFAULT_SALES_CHANNEL_TOKEN_KEY,
                this.vendureConfig.apiOptions.channelTokenKey ?? DEFAULT_CHANNEL_TOKEN_KEY,
                this.vendureConfig.apiOptions.storeHeaderKey ?? DEFAULT_STORE_HEADER_KEY,
                this.vendureConfig.apiOptions.sellerHeaderKey ?? DEFAULT_SELLER_HEADER_KEY,
                this.vendureConfig.apiOptions.marketCodeKey ?? DEFAULT_MARKET_CODE_KEY,
            ];
            const saved = new Map<string, any>();
            for (const key of keys) {
                if (key in this.headers) {
                    saved.set(key, this.headers[key]);
                    delete this.headers[key];
                }
            }
            try {
                await this.query(logoutMutation);
            } finally {
                for (const [key, value] of saved) {
                    this.headers[key] = value;
                }
            }
        }
    }

    private async makeGraphQlRequest(
        query: DocumentNode,
        variables?: { [key: string]: any },
        queryParams?: QueryParams,
    ): Promise<Response> {
        const queryString = print(query);
        const body = JSON.stringify({
            query: queryString,
            variables: variables ? variables : undefined,
        });

        const apiUrl = this.getApiUrl();
        const url = queryParams ? apiUrl + `?${stringify(queryParams)}` : apiUrl;

        return this.fetch(url, {
            method: 'POST',
            body,
        });
    }

    private getApiUrl(): string {
        return typeof this.apiUrl === 'function' ? this.apiUrl() : this.apiUrl;
    }

    private async getResult(response: Response): Promise<any> {
        const contentType = response.headers.get('Content-Type');
        if (contentType && contentType.startsWith('application/json')) {
            return response.json();
        } else {
            return response.text();
        }
    }

    /**
     * @description
     * Perform a file upload mutation.
     *
     * Upload spec: https://github.com/jaydenseric/graphql-multipart-request-spec
     *
     * Discussion of issue: https://github.com/jaydenseric/apollo-upload-client/issues/32
     *
     * @param mutation - GraphQL document for a mutation that has input files
     * with the Upload type.
     * @param filePaths - Array of paths to files, in the same order that the
     * corresponding Upload fields appear in the variables for the mutation.
     * @param mapVariables - Function that must return the variables for the
     * mutation, with `null` as the value for each `Upload` field.
     * @param contentTypeOverrides - Optional overrides for the `Content-Type` of individual file
     * parts, keyed by their index in `filePaths`. Used to simulate a client spoofing the
     * Content-Type header independently of the actual file contents (e.g. via a proxy tool).
     *
     * @example
     * ```ts
     * // Testing a custom mutation:
     * const result = await client.fileUploadMutation({
     *   mutation: gql`
     *     mutation AddSellerImages($input: AddSellerImagesInput!) {
     *       addSellerImages(input: $input) {
     *         id
     *         name
     *       }
     *     }
     *   `,
     *   filePaths: ['./images/profile-picture.jpg', './images/logo.png'],
     *   mapVariables: () => ({
     *     name: "George's Pans",
     *     profilePicture: null,  // corresponds to filePaths[0]
     *     branding: {
     *       logo: null  // corresponds to filePaths[1]
     *     }
     *   })
     * });
     * ```
     */
    async fileUploadMutation(options: {
        mutation: DocumentNode;
        filePaths: string[];
        mapVariables: (filePaths: string[]) => any;
        contentTypeOverrides?: { [index: number]: string };
    }): Promise<any> {
        const { mutation, filePaths, mapVariables, contentTypeOverrides } = options;

        const postData = createUploadPostData(mutation, filePaths, mapVariables);
        const body = new FormData();
        body.append('operations', JSON.stringify(postData.operations));
        body.append(
            'map',
            '{' +
                Object.entries(postData.map)
                    .map(([i, mapPath]) => `"${i}":["${mapPath}"]`)
                    .join(',') +
                '}',
        );
        postData.filePaths.forEach((filePath, index) => {
            const file = fs.readFileSync(filePath.file);
            // Native FormData inherits its part Content-Type from the Blob's
            // `type` field. `form-data` previously did this lookup automatically
            // via the `mime-types` package, so we reproduce it explicitly. An
            // explicit `contentTypeOverrides` entry takes precedence, allowing a
            // test to spoof the part's Content-Type independently of the file.
            const type = contentTypeOverrides?.[index] ?? (mime.lookup(filePath.file) || undefined);
            const blob = type ? new Blob([file], { type }) : new Blob([file]);
            body.append(filePath.name, blob, filePath.file);
        });

        const result = await fetch(this.getApiUrl(), {
            method: 'POST',
            body,
            headers: {
                ...this.headers,
            },
        });
        const response = (await result.json()) as any;
        if (response.errors && response.errors.length) {
            const error = response.errors[0];
            throw new Error(error.message);
        }
        return response.data;
    }
}

export class ClientError extends Error {
    constructor(
        public response: any,
        public request: any,
    ) {
        super(ClientError.extractMessage(response));
    }
    private static extractMessage(response: any): string {
        if (response.errors) {
            return response.errors[0].message;
        } else {
            return `GraphQL Error (Code: ${response.status as number})`;
        }
    }
}
