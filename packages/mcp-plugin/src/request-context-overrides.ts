import { CachedSession, I18nRequest, RequestContext } from '@vendure/core';

/**
 * Rebuilds a context created by `RequestContextService.create()` with request-level session,
 * request, authorization and translation overrides.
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
    const req = 'req' in overrides ? overrides.req : (base.req as I18nRequest | undefined);
    const fallbackTranslate = ((key: string, vars?: Record<string, unknown>) =>
        base.translate(key, vars as { [key: string]: string | number } | undefined)) as I18nRequest['t'];
    return new RequestContext({
        req,
        apiType: base.apiType,
        store: base.store,
        market: base.market,
        salesChannel: base.salesChannel,
        seller: base.seller,
        isGlobal: base.isGlobal,
        session: 'session' in overrides ? overrides.session : base.session,
        languageCode: base.languageCode,
        acceptedLanguageCodes: base.acceptedLanguageCodes,
        currencyCode: base.currencyCode,
        isAuthorized: overrides.isAuthorized ?? base.serialize()._isAuthorized,
        authorizedAsOwnerOnly: overrides.authorizedAsOwnerOnly ?? base.authorizedAsOwnerOnly,
        translationFn: req?.t ?? fallbackTranslate,
        requestId: base.requestId,
    });
}
