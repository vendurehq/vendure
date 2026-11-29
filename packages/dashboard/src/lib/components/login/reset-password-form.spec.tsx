import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { globalRegistry } from '../../framework/registry/global-registry.js';

import { ResetPasswordForm } from './reset-password-form.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// #5946 — password reset must mount the login extensions used by sign-in plugins.
describe('ResetPasswordForm login extensions', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let queryClient: QueryClient;
    let originalExtensions: ReturnType<typeof globalRegistry.get<'loginExtensions'>>;

    beforeEach(() => {
        originalExtensions = globalRegistry.get('loginExtensions');
        globalRegistry.set('loginExtensions', () => ({}));
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        queryClient.clear();
        container.remove();
        globalRegistry.set('loginExtensions', () => originalExtensions);
        vi.restoreAllMocks();
    });

    async function renderForm(token: string | undefined = 'test-token') {
        const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
        const routeTree = createRootRoute({ component: () => <ResetPasswordForm token={token} /> });
        const router = createRouter({
            routeTree,
            history: createMemoryHistory({ initialEntries: ['/'] }),
        });
        await act(async () => {
            await router.load();
            root.render(
                <I18nProvider i18n={i18n}>
                    <QueryClientProvider client={queryClient}>
                        <RouterProvider router={router} />
                    </QueryClientProvider>
                </I18nProvider>,
            );
        });
    }

    it('renders the beforeForm extension before the password fields', async () => {
        globalRegistry.set('loginExtensions', () => ({
            beforeForm: { component: () => <p>Custom sign-in instructions</p> },
        }));

        await renderForm();

        const extension = Array.from(container.querySelectorAll('p')).find(
            element => element.textContent === 'Custom sign-in instructions',
        );
        expect(extension).toBeDefined();
        expect(extension!.compareDocumentPosition(container.querySelector('#field-password')!))
            .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        expect(container.querySelector('#field-confirm-password')).not.toBeNull();
    });

    it('renders the afterForm extension after the reset controls', async () => {
        globalRegistry.set('loginExtensions', () => ({
            afterForm: { component: () => <button type="button">Continue with two-factor sign-in</button> },
        }));

        await renderForm();

        const extension = Array.from(container.querySelectorAll('button')).find(
            element => element.textContent === 'Continue with two-factor sign-in',
        );
        expect(extension).toBeDefined();
        expect(container.querySelector('button[type="submit"]')!.compareDocumentPosition(extension!))
            .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });

    it('keeps the default reset form when no login extensions are configured', async () => {
        await renderForm();

        expect(container.querySelector('h1')?.textContent).toBe('Reset your password');
        expect(container.querySelector('#field-password')).not.toBeNull();
        expect(container.querySelector('#field-confirm-password')).not.toBeNull();
        expect(container.querySelector('button[type="submit"]')?.textContent).toBe('Reset password');
    });
});
