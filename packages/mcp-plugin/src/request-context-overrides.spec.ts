import { RequestContext } from '@vendure/core';
import { describe, expect, it } from 'vitest';

import { withRequestContextOverrides } from './request-context-overrides';

describe('withRequestContextOverrides', () => {
    it('clones the base context and applies req, translationFn, session and authorization overrides without mutating base', () => {
        const initialReq = { headers: { host: 'before.test' } } as any;
        const base = new RequestContext({
            apiType: 'shop',
            store: { id: 1, code: 'default' } as never,
            languageCode: 'en' as never,
            currencyCode: 'USD' as never,
            req: initialReq,
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        } as never);

        const nextReq = {
            headers: { host: 'after.test' },
            t: ((key: string) => `translated:${key}`) as any,
        } as any;
        const nextSession = { id: 's1', token: 'tok', expires: new Date(Date.now() + 60_000) } as any;

        const updated = withRequestContextOverrides(base, {
            req: nextReq,
            session: nextSession,
            isAuthorized: false,
            authorizedAsOwnerOnly: true,
        });

        expect(updated).toBeInstanceOf(RequestContext);
        expect(updated).not.toBe(base);
        expect(updated.req).toBe(nextReq);
        expect(updated.translate('greeting')).toBe('translated:greeting');
        expect(updated.session).toBe(nextSession);
        expect(updated.serialize()._isAuthorized).toBe(false);
        expect(updated.authorizedAsOwnerOnly).toBe(true);
        expect(updated.store).toEqual({ id: 1, code: 'default' });

        // Base context must remain untouched.
        expect(base.req).toBe(initialReq);
        expect(base.session).toBeUndefined();
        expect(base.serialize()._isAuthorized).toBe(true);
        expect(base.authorizedAsOwnerOnly).toBe(false);
    });

    it('supports clearing an existing session when session: undefined is explicitly passed', () => {
        const base = new RequestContext({
            apiType: 'shop',
            store: { id: 1, code: 'default' } as never,
            languageCode: 'en' as never,
            currencyCode: 'USD' as never,
            session: { id: 's1', token: 'tok' } as never,
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        } as never);

        const cleared = withRequestContextOverrides(base, { session: undefined });
        expect(cleared.session).toBeUndefined();
        expect(base.session).toEqual({ id: 's1', token: 'tok' });
    });
});
