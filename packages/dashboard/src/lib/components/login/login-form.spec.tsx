import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    defineDashboardExtension,
    executeDashboardExtensionCallbacks,
} from '../../framework/extension-api/define-dashboard-extension.js';
import type { DashboardExtension } from '../../framework/extension-api/extension-api-types.js';
import { globalRegistry } from '../../framework/registry/global-registry.js';
import { LoginForm } from './login-form.js';

vi.mock('@tanstack/react-router', () => ({
    Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
}));

function renderLoginForm(): string {
    return renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
            <LoginForm />
        </I18nProvider>,
    );
}

function marker(id: string) {
    return () => <div data-login-ext={id} />;
}

function renderedMarkers(): string[] {
    const html = renderLoginForm();
    return [...html.matchAll(/data-login-ext="([^"]+)"/g)].map(match => match[1]);
}

// Mirrors the app bootstrap: every extension is defined first, then all callbacks run once.
function registerLoginExtensions(...logins: Array<DashboardExtension['login']>) {
    for (const login of logins) {
        defineDashboardExtension({ login });
    }
    executeDashboardExtensionCallbacks();
}

describe('LoginForm extensions', () => {
    beforeAll(() => {
        // I18nProvider renders nothing until a locale is active.
        i18n.loadAndActivate({ locale: 'en', messages: {} });
    });

    beforeEach(() => {
        (globalRegistry as any).registry.delete('loginExtensions');
        (globalRegistry as any).registry.set('registerDashboardExtensionCallbacks', new Set<() => void>());
    });

    // Two extensions that register the same position must both render, in registration order.
    it.each([
        ['A then B', ['a', 'b']],
        ['B then A', ['b', 'a']],
    ])('renders every afterForm component in registration order (%s)', (_label, order) => {
        registerLoginExtensions(...order.map(id => ({ afterForm: { component: marker(id) } })));

        expect(renderedMarkers()).toEqual(order);
    });

    it.each([
        ['A then B', ['a', 'b']],
        ['B then A', ['b', 'a']],
    ])('renders every beforeForm component in registration order (%s)', (_label, order) => {
        registerLoginExtensions(...order.map(id => ({ beforeForm: { component: marker(id) } })));

        expect(renderedMarkers()).toEqual(order);
    });

    it('renders a beforeForm and an afterForm registered by the same extension', () => {
        registerLoginExtensions({
            beforeForm: { component: marker('before') },
            afterForm: { component: marker('after') },
        });

        expect(renderedMarkers()).toEqual(['before', 'after']);
    });

    it('replaces the default logo with a single logo override', () => {
        // The default logo is the only element with this class.
        const defaultLogoClass = 'text-brand h-8 w-auto';
        expect(renderLoginForm()).toContain(defaultLogoClass);

        registerLoginExtensions({ logo: { component: marker('logo') } });

        expect(renderedMarkers()).toEqual(['logo']);
        expect(renderLoginForm()).not.toContain(defaultLogoClass);
    });

    it('keeps the last registered logo when several extensions register one', () => {
        registerLoginExtensions(
            { logo: { component: marker('first') } },
            { logo: { component: marker('second') } },
        );

        expect(renderedMarkers()).toEqual(['second']);
    });
});

describe('LoginForm autofill', () => {
    beforeAll(() => {
        i18n.loadAndActivate({ locale: 'en', messages: {} });
    });

    // Password managers such as KeeperFill rely on these tokens to detect the login form
    it('marks the credential inputs with username and current-password autocomplete tokens', () => {
        const html = renderLoginForm();

        const usernameInput = html.match(/<input[^>]*name="username"[^>]*>/)?.[0];
        const passwordInput = html.match(/<input[^>]*name="password"[^>]*>/)?.[0];

        // HTML attribute names are case-insensitive; React's static markup keeps the camelCase prop name
        expect(usernameInput).toMatch(/autocomplete="username"/i);
        expect(passwordInput).toMatch(/autocomplete="current-password"/i);
    });
});
