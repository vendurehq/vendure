import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from './permissions-spec-setup.js';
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

async function renderGranted(permissions: string[]) {
    roles.current = [{ id: '1', permissions }];
    const container = renderWithProviders(<RolePermissionsDisplay value={['1']} />);
    await act(() => vi.waitFor(() => expect(container.textContent).toContain('Show all permissions')));
    return {
        granted: Array.from(container.querySelectorAll('[data-slot="badge"]')).map(
            badge => badge.textContent,
        ),
        text: container.textContent,
    };
}

// OSS-1804 — the SuperAdmin Role lists no permissions of its own, the server grants it every
// assignable one.
describe('RolePermissionsDisplay', () => {
    it('shows every assignable permission as granted for the SuperAdmin Role', async () => {
        const { granted, text } = await renderGranted(['Authenticated', 'SuperAdmin']);

        expect(granted).toEqual(['Read', 'Delete']);
        expect(text).not.toContain('grant no permissions');
    });

    it('shows only the listed permissions for another Role', async () => {
        expect((await renderGranted(['Authenticated', 'ReadOrder'])).granted).toEqual(['Read']);
    });
});
