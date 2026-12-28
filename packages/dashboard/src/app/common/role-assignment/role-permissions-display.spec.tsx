import { I18n, Messages, setupI18n } from '@lingui/core';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '../../routes/_authenticated/_administrators/components/permissions-spec-setup.js';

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
            { name: 'ManagePlugins', description: '', assignable: true },
        ],
    }),
}));

async function renderGranted(permissions: string[], i18n?: I18n) {
    roles.current = [{ id: '1', permissions }];
    const container = renderWithProviders(<RolePermissionsDisplay value={['1']} />, i18n);
    await act(() => vi.waitFor(() => expect(container.textContent).toContain('Show all permissions')));
    return {
        granted: Array.from(container.querySelectorAll('[data-slot="badge"]')).map(
            badge => badge.textContent,
        ),
        text: container.textContent,
        container,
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

    // OSS-1537 — the page block is already a card, so the list draws no frame of its own
    it('lists one row per permission group, without a frame', async () => {
        const { container } = await renderGranted(['ReadOrder', 'ManagePlugins']);

        const list = container.querySelector('[role="list"]');
        const rows = Array.from(list?.querySelectorAll('[data-slot="list-row"][role="listitem"]') ?? []);
        expect(rows.map(row => row.textContent)).toEqual(['ManagePlugins', 'OrderRead']);
        expect(list?.className.split(' ')).not.toContain('border');
    });

    it('shows a message and no list when the Roles grant nothing', async () => {
        const { container, text } = await renderGranted(['Authenticated']);

        expect(text).toContain('The assigned roles grant no permissions on this Store.');
        expect(container.querySelector('[role="list"]')).toBeNull();
    });

    // A permission outside the CRUD groups is listed under its own name.
    describe('server-provided permission names', () => {
        afterEach(() => {
            vi.unstubAllEnvs();
            vi.restoreAllMocks();
        });

        async function renderInProduction(messages: Messages) {
            vi.stubEnv('NODE_ENV', 'production');
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const i18n = setupI18n();
            i18n.loadAndActivate({ locale: 'en', messages });
            const { text } = await renderGranted(['ManagePlugins'], i18n);
            // Only the warnings about the permission name. The component's own messages are
            // compiled by the Lingui macro, and only miss from the empty test catalog.
            const warnings = warn.mock.calls.filter(
                ([message]) =>
                    String(message).includes('Uncompiled message detected') &&
                    String(message).includes('> ManagePlugins'),
            );
            return { text, warnings };
        }

        it('shows them as they are when the catalog has no entry', async () => {
            const { text, warnings } = await renderInProduction({});
            expect(text).toContain('ManagePlugins');
            expect(warnings).toHaveLength(0);
        });

        it('translates them when the catalog has an entry', async () => {
            const { text, warnings } = await renderInProduction({ ManagePlugins: ['Plugins verwalten'] });
            expect(text).toContain('Plugins verwalten');
            expect(warnings).toHaveLength(0);
        });
    });
});
