import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { UserSettings } from '../../providers/user-settings.js';

const userSettings = vi.hoisted(() => ({
    current: {} as Record<string, any>,
}));

const setupChecklist = vi.hoisted(() => ({
    current: { visible: false, isWaiting: false, isLate: false },
}));

const router = vi.hoisted(() => ({ options: { defaultPendingMs: 200 } }));

vi.mock('@tanstack/react-router', async importOriginal => ({
    ...(await importOriginal<object>()),
    useRouter: () => router,
}));

vi.mock('@/vdb/components/layout/route-pending.js', () => ({
    RoutePending: () => <div data-testid="route-pending" />,
}));

vi.mock('@/vdb/hooks/use-user-settings.js', () => ({
    useUserSettings: () => userSettings.current,
}));

vi.mock('@/vdb/hooks/use-permissions.js', () => {
    const hasPermissions = () => true;
    return { usePermissions: () => ({ hasPermissions }) };
});

// The admin of one Store: Home works in the Dashboard's Store and offers no Store select
vi.mock('@/vdb/hooks/use-scope.js', () => {
    const scope = {
        scope: { kind: 'STORE', storeId: '1' },
        stores: { items: [{ id: '1' }], isLoading: false },
        coverage: { global: false, storeIds: ['1'], sellerIds: [] },
        setScope: () => undefined,
    };
    return { useScope: () => scope };
});

vi.mock('@/vdb/components/shared/local-scope-provider.js', () => ({
    LocalScopeProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('@/vdb/hooks/use-insights-refresh.js', () => ({
    useInsightsRefresh: () => ({ refresh: () => undefined, isRefreshing: false }),
}));

vi.mock('../../../app/routes/_authenticated/components/setup-checklist.js', () => ({
    SetupChecklist: () => null,
    useLateFindingsToast: () => undefined,
    useSetupChecklist: () => setupChecklist.current,
}));

vi.mock('@/vdb/framework/dashboard-widget/widget-extensions.js', () => {
    const widget = (id: string) => ({
        id,
        name: id,
        component: () => <div data-widget={id} />,
        defaultSize: { w: 4, h: 3 },
    });
    const widgets: Record<string, ReturnType<typeof widget>> = {
        first: widget('first'),
        second: widget('second'),
    };
    return {
        getDashboardWidget: (id: string) => widgets[id],
        getDashboardWidgetFilters: () => [],
        getVisibleDashboardWidgets: () => Object.entries(widgets),
    };
});

vi.mock('@/vdb/framework/layout-engine/page-layout.js', () => {
    const Passthrough = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
    return {
        Page: Passthrough,
        PageTitle: Passthrough,
        PageActionBar: Passthrough,
        PageLayout: Passthrough,
        FullWidthPageBlock: Passthrough,
    };
});

vi.mock('@/vdb/framework/layout-engine/action-bar-item-wrapper.js', () => ({
    ActionBarItem: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/vdb/components/date-range-picker.js', () => ({ DateRangePicker: () => null }));

vi.mock('@/vdb/components/ui/tooltip.js', () => ({
    Tooltip: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
    TooltipTrigger: ({ render, children }: { render: React.ReactElement; children?: React.ReactNode }) =>
        React.cloneElement(render, undefined, children),
    TooltipContent: () => null,
}));

vi.mock('@/vdb/components/ui/grid-layout.js', async importOriginal => ({
    ...(await importOriginal<object>()),
    GridLayout: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// Loading the page module compiles its whole import tree, which takes several seconds
async function loadDashboardPage() {
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: vi.fn().mockImplementation((query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
        })),
    });
    const { Route } = await import('../../../app/routes/_authenticated/index.js');
    vi.spyOn(Route, 'useSearch').mockReturnValue({} as any);
    vi.spyOn(Route, 'useNavigate').mockReturnValue(vi.fn() as any);
    const DashboardPage = Route.options.component as React.ComponentType;
    // The router plugin splits route components into lazily loaded chunks
    await (DashboardPage as { preload?: () => Promise<void> }).preload?.();
    return DashboardPage;
}

// #5646 — the Insights page must rebuild its layout draft from the stored value when the user
// settings are initialized again, e.g. by a successful read that follows a failed one
describe('Insights page draft after the user settings are initialized again', () => {
    let container: HTMLDivElement;
    let root: Root;
    let DashboardPage: React.ComponentType;
    const saveWidgetInstanceLayouts = vi.fn();
    const setHiddenWidgets = vi.fn();

    function setUserSettings(settings: Partial<UserSettings>, settingsInitializedAt: number) {
        userSettings.current = {
            settings,
            settingsReady: true,
            settingsInitializedAt,
            saveWidgetInstanceLayouts,
            setHiddenWidgets,
            updateWidgetInstanceConfig: vi.fn(),
        };
    }

    async function render() {
        await act(async () => {
            root.render(
                <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                    <DashboardPage />
                </I18nProvider>,
            );
        });
    }

    function shownWidgets() {
        return Array.from(container.querySelectorAll('[data-widget]')).map(el =>
            el.getAttribute('data-widget'),
        );
    }

    async function clickButton(name: string) {
        const button = Array.from(container.querySelectorAll('button')).find(
            el => el.getAttribute('aria-label') === name || el.textContent === name,
        );
        expect(button, `button "${name}"`).toBeDefined();
        await act(async () => button!.click());
    }

    beforeAll(async () => {
        DashboardPage = await loadDashboardPage();
    }, 60_000);

    beforeEach(() => {
        saveWidgetInstanceLayouts.mockReset();
        setHiddenWidgets.mockReset();
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
    });

    it('rebuilds the draft from the stored value outside edit mode', async () => {
        setUserSettings({ hiddenWidgets: [] }, 1);
        await render();
        expect(shownWidgets()).toEqual(['first', 'second']);

        setUserSettings({ hiddenWidgets: ['second'] }, 2);
        await render();
        expect(shownWidgets()).toEqual(['first']);
    });

    it('rebuilds the draft instead of saving it when the settings were initialized while editing', async () => {
        setUserSettings({ hiddenWidgets: [] }, 1);
        await render();
        await clickButton('Edit layout');

        setUserSettings({ hiddenWidgets: ['second'] }, 2);
        await render();
        expect(shownWidgets()).toEqual(['first', 'second']);

        await clickButton('Save Layout');
        expect(saveWidgetInstanceLayouts).not.toHaveBeenCalled();
        expect(setHiddenWidgets).not.toHaveBeenCalled();
        expect(shownWidgets()).toEqual(['first']);
    });

    it('saves the draft when the settings were not initialized while editing', async () => {
        setUserSettings({ hiddenWidgets: [] }, 1);
        await render();
        await clickButton('Edit layout');
        await clickButton('Save Layout');

        expect(saveWidgetInstanceLayouts).toHaveBeenCalledTimes(1);
        expect(setHiddenWidgets).toHaveBeenCalledWith([]);
    });
});

// OSS-1947 — while the first setup check holds the page back, its pending view shows after the
// router's own pending delay, and not at all when the check answers first
describe('Insights page pending view while the setup check runs', () => {
    let container: HTMLDivElement;
    let root: Root;
    let DashboardPage: React.ComponentType;

    const render = async (isWaiting: boolean) => {
        setupChecklist.current = { visible: false, isWaiting, isLate: false };
        await act(async () => {
            root.render(
                <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                    <DashboardPage />
                </I18nProvider>,
            );
        });
    };
    const pass = async (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
    const isPendingShown = () => !!container.querySelector('[data-testid="route-pending"]');

    beforeAll(async () => {
        DashboardPage = await loadDashboardPage();
    }, 60_000);

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        router.options.defaultPendingMs = 500;
        userSettings.current = {
            settings: { hiddenWidgets: [] },
            settingsReady: true,
            settingsInitializedAt: 1,
            saveWidgetInstanceLayouts: vi.fn(),
            setHiddenWidgets: vi.fn(),
            updateWidgetInstanceConfig: vi.fn(),
        };
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        setupChecklist.current = { visible: false, isWaiting: false, isLate: false };
        router.options.defaultPendingMs = 200;
        vi.useRealTimers();
    });

    it('shows the pending view after the pending delay of the router', async () => {
        await render(true);
        await pass(499);
        expect(isPendingShown()).toBe(false);
        await pass(1);
        expect(isPendingShown()).toBe(true);

        await render(false);
        expect(isPendingShown()).toBe(false);
    });

    it('shows no pending view when the check answers within the delay', async () => {
        await render(true);
        await pass(300);
        expect(isPendingShown()).toBe(false);
        await render(false);
        await pass(1000);
        expect(isPendingShown()).toBe(false);
    });
});
