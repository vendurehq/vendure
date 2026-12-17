import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    scopedApi: { query: () => undefined },
    queryKey: undefined as string | undefined,
}));

vi.mock('@/vdb/hooks/use-scoped-api.js', () => ({ useScopedApi: () => mocks.scopedApi }));
vi.mock('@/vdb/hooks/use-local-scope.js', () => ({
    useLocalScope: () => (mocks.queryKey ? { queryKey: mocks.queryKey } : undefined),
}));

import { type InsightsWidgetScope, useInsightsWidgetScope } from './use-insights-widget-scope.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function widgetScope(queryKey: string | undefined) {
    mocks.queryKey = queryKey;
    let seen: InsightsWidgetScope | undefined;
    function Probe() {
        seen = useInsightsWidgetScope();
        return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<Probe />));
    act(() => root.unmount());
    return seen!;
}

const data = { total: 10 };

// OSS-2005 — the widgets of the Insights page show its Store, which can be another one than the Dashboard's
describe('useInsightsWidgetScope', () => {
    it("gives the page's API client and query key part", () => {
        const scope = widgetScope('local-scope:STORE:2');
        expect(scope.api).toBe(mocks.scopedApi);
        expect(scope.queryKey).toBe('local-scope:STORE:2');
    });

    it("keeps the figures on screen while the same Store's query loads again", () => {
        const { placeholderData } = widgetScope('local-scope:STORE:2');
        expect(placeholderData(data, { queryKey: ['widget', 'last-week', 'local-scope:STORE:2'] })).toBe(
            data,
        );
    });

    it('drops the figures of the Store shown before', () => {
        const { placeholderData } = widgetScope('local-scope:STORE:2');
        expect(
            placeholderData(data, { queryKey: ['widget', 'last-week', 'local-scope:STORE:1'] }),
        ).toBeUndefined();
        expect(placeholderData(data, { queryKey: ['widget', 'last-week', undefined] })).toBeUndefined();
    });

    it('compares the last part of the query key only', () => {
        const { placeholderData } = widgetScope(undefined);
        expect(
            placeholderData(data, { queryKey: ['widget', undefined, 'local-scope:STORE:1'] }),
        ).toBeUndefined();
        expect(placeholderData(data, { queryKey: ['widget', 'last-week', undefined] })).toBe(data);
    });

    it('has nothing to keep on the first load', () => {
        expect(widgetScope('local-scope:STORE:2').placeholderData(undefined, undefined)).toBeUndefined();
    });
});
