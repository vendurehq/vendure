import { I18n, Messages, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RolePermissionsDisplay } from './role-permissions-display.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/vdb/graphql/api.js', () => ({
    api: {
        query: vi.fn().mockResolvedValue({
            roles: {
                items: [
                    {
                        id: '1',
                        code: 'catalog-manager',
                        permissions: ['ManagePlugins'],
                    },
                ],
            },
        }),
    },
}));

vi.mock('@/vdb/hooks/use-grouped-permissions.js', () => ({
    useGroupedPermissions: () => [
        {
            // A permission outside the CRUD groups is listed under its own name.
            id: 'section-plugins',
            label: 'ManagePlugins',
            description: 'Grants permission to manage plugins',
            permissions: [
                {
                    name: 'ManagePlugins',
                    description: 'Grants permission to manage plugins',
                    assignable: true,
                },
            ],
        },
    ],
}));

describe('RolePermissionsDisplay', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let warn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.unstubAllEnvs();
        warn.mockRestore();
    });

    function productionI18n(messages: Messages): I18n {
        vi.stubEnv('NODE_ENV', 'production');
        const i18n = setupI18n();
        i18n.loadAndActivate({ locale: 'en', messages });
        return i18n;
    }

    async function render(i18n: I18n) {
        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <QueryClientProvider client={new QueryClient()}>
                        <RolePermissionsDisplay value={['1']} />
                    </QueryClientProvider>
                </I18nProvider>,
            );
        });
        await act(async () => {
            await vi.waitFor(() => expect(container.textContent).toContain('Show all permissions'));
        });
    }

    // The warnings about the server-provided permission name. The component's own messages are
    // compiled by the Lingui macro, and only miss from the empty test catalog.
    function uncompiledWarnings() {
        return warn.mock.calls.filter(
            ([message]) =>
                String(message).includes('Uncompiled message detected') &&
                String(message).includes('> ManagePlugins'),
        );
    }

    it('shows server-provided permission names as they are when the catalog has no entry', async () => {
        await render(productionI18n({}));

        expect(container.textContent).toContain('ManagePlugins');
        expect(uncompiledWarnings()).toHaveLength(0);
    });

    it('translates permission names that have a catalog entry', async () => {
        await render(productionI18n({ ManagePlugins: ['Plugins verwalten'] }));

        expect(container.textContent).toContain('Plugins verwalten');
        expect(uncompiledWarnings()).toHaveLength(0);
    });
});
