/**
 * The Vendure error code of a failed GraphQL request. `api.query`/`api.mutate` throw a
 * `GraphQLRequestError`, which carries it in `extensions.code`.
 */
export function getApiErrorCode(error: unknown) {
    return (error as { extensions?: { code?: unknown } } | null)?.extensions?.code;
}

// Errors which the user can act on, such as a duplicate SKU, a missing permission or a deleted
// entity. The server writes their messages for the user.
const USER_FACING_ERROR_CODES: ReadonlySet<unknown> = new Set([
    'USER_INPUT_ERROR',
    'FORBIDDEN',
    'ENTITY_NOT_FOUND',
]);

/** The API's message for an error the user can act on. Undefined for any other error. */
export function getUserFacingErrorMessage(error: unknown) {
    if (!USER_FACING_ERROR_CODES.has(getApiErrorCode(error))) return undefined;
    return (error as Error).message || undefined;
}
