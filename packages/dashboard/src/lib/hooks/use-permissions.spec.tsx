import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const useAuthMock = vi.hoisted(() => vi.fn());
const useScopeMock = vi.hoisted(() => vi.fn());

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('./use-auth.js', () => ({ useAuth: useAuthMock }));
vi.mock('./use-scope.js', () => ({ useScope: useScopeMock }));
vi.mock('./use-permission-scopes-by-name.js', () => ({
    usePermissionScopesByName: () => new Map([['UpdateStore', ['GLOBAL', 'STORE']]]),
}));

import { usePermissions } from './use-permissions.js';

type HookResult = ReturnType<typeof usePermissions>;

describe('usePermissions', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let result: HookResult | undefined;

    function render() {
        function Probe() {
            result = usePermissions();
            return null;
        }
        act(() => {
            root.render(<Probe />);
        });
        return result as HookResult;
    }

    beforeEach(() => {
        container = document.createElement('div');
        root = createRoot(container);
        useScopeMock.mockReturnValue({ scope: { kind: 'STORE', storeId: '2' } });
    });

    afterEach(() => {
        act(() => root.unmount());
        vi.clearAllMocks();
    });

    // A settings store field with the global scope needs a global role assignment to write
    it('hasGlobalPermissions ignores a role assignment in the active Store', () => {
        useAuthMock.mockReturnValue({
            scopes: { global: [], stores: [{ storeId: '2', permissions: ['UpdateStore'] }] },
        });
        const { hasPermissions, hasGlobalPermissions } = render();
        expect(hasPermissions(['UpdateStore'])).toBe(true);
        expect(hasGlobalPermissions(['UpdateStore'])).toBe(false);
    });

    it('hasGlobalPermissions is true for a global role assignment', () => {
        useAuthMock.mockReturnValue({ scopes: { global: ['UpdateStore'], stores: [] } });
        expect(render().hasGlobalPermissions(['UpdateStore'])).toBe(true);
    });

    it('hasGlobalPermissions is false until the permissions have loaded', () => {
        useAuthMock.mockReturnValue({ scopes: undefined });
        expect(render().hasGlobalPermissions(['UpdateStore'])).toBe(false);
    });
});
