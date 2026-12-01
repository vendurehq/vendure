import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RolePermissionsDisplay } from './role-permissions-display.js';

const roles = vi.hoisted(() => ({ current: [] as Array<{ id: string; permissions: string[] }> }));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: {
        query: () =>
            Promise.resolve({
                roles: {
                    items: roles.current.map(role => ({ ...role, code: role.id, description: role.id })),
                },
            }),
    },
}));
vi.mock('@/vdb/hooks/use-server-config.js', () => ({
    useServerConfig: () => ({
        permissions: [
            { name: 'ReadOrder', description: '', assignable: true },
            { name: 'DeleteOrder', description: '', assignable: true },
            { name: 'ReadLedger', description: '', assignable: false },
        ],
    }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

async function renderGranted(permissions: string[]) {
    roles.current = [{ id: '1', permissions }];
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <QueryClientProvider client={new QueryClient()}>
                    <RolePermissionsDisplay value={['1']} />
                </QueryClientProvider>
            </I18nProvider>,
        ),
    );
    await act(() => vi.waitFor(() => expect(container.textContent).toContain('Show all permissions')));
    return Array.from(container.querySelectorAll('[data-slot="badge"]')).map(badge => badge.textContent);
}

// OSS-1804 — the SuperAdmin Role lists no permissions of its own, the server grants it every
// assignable one.
describe('RolePermissionsDisplay', () => {
    it('shows every assignable permission as granted for the SuperAdmin Role', async () => {
        expect(await renderGranted(['Authenticated', 'SuperAdmin'])).toEqual(['Read', 'Delete']);
        expect(container.textContent).not.toContain('grant no permissions');
    });

    it('shows only the listed permissions for another Role', async () => {
        expect(await renderGranted(['Authenticated', 'ReadOrder'])).toEqual(['Read']);
    });
});
