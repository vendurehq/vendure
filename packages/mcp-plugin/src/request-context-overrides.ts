import { CachedSession, I18nRequest, RequestContext } from '@vendure/core';

/**
 * Clones a context created by `RequestContextService.create()` and applies request-level session,
 * request, authorization and translation overrides without referencing legacy `Channel` properties.
 */
export function withRequestContextOverrides(
    base: RequestContext,
    overrides: {
        req?: I18nRequest;
        session?: CachedSession;
        isAuthorized?: boolean;
        authorizedAsOwnerOnly?: boolean;
    },
): RequestContext {
    const copy = base.copy() as unknown as {
        _req?: I18nRequest;
        _session?: CachedSession;
        _isAuthorized?: boolean;
        _authorizedAsOwnerOnly?: boolean;
        _translationFn?: I18nRequest['t'];
    };
    if ('session' in overrides) {
        copy._session = overrides.session;
    }
    if (overrides.isAuthorized !== undefined) {
        copy._isAuthorized = overrides.isAuthorized;
    }
    if (overrides.authorizedAsOwnerOnly !== undefined) {
        copy._authorizedAsOwnerOnly = overrides.authorizedAsOwnerOnly;
    }
    if ('req' in overrides && overrides.req !== undefined) {
        copy._req = overrides.req;
        if (overrides.req.t) {
            copy._translationFn = overrides.req.t;
        }
    }
    return copy as unknown as RequestContext;
}
