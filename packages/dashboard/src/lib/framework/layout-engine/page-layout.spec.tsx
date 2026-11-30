import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { useForm } from 'react-hook-form';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UserSettingsContext, type UserSettingsContextType } from '../../providers/user-settings.js';
import type { ActionBarItemPosition } from '../extension-api/types/layout.js';
import { createPlatformPromotionState } from '../platform-promotion/platform-promotion.fixture.js';
import { globalRegistry } from '../registry/global-registry.js';
import { ActionBarItem } from './action-bar-item-wrapper.js';
import { registerDashboardActionBarItem, registerDashboardPageBlock } from './layout-extensions.js';
import { PageActionsSlotContext } from './page-actions-slot-context.js';
import { Page, PageActionBar, PageBlock, PageLayout, PageTitle } from './page-layout.js';
import { PageContext } from './page-provider.js';

const useIsMobileMock = vi.hoisted(() => vi.fn(() => false));
const hasPermissionsMock = vi.hoisted(() => vi.fn((_perms: string[]) => true));
const platformPromotionMock = vi.hoisted(() => ({ hideAll: true }));

vi.mock('@/vdb/hooks/use-platform-promotion.js', () => ({
    usePlatformPromotion: () => createPlatformPromotionState([], platformPromotionMock.hideAll),
}));

vi.mock('@/vdb/components/shared/navigation-confirmation.js', () => ({
    NavigationConfirmation: () => null,
}));

vi.mock('@/vdb/hooks/use-mobile.js', () => ({
    useIsMobile: useIsMobileMock,
}));

vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        hasPermissions: hasPermissionsMock,
    }),
}));

vi.mock('@/vdb/hooks/use-local-format.js', () => ({
    useLocalFormat: () => ({
        formatDate: (value: string | Date) => String(value),
    }),
}));

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

function registerBlock(
    id: string,
    order: 'before' | 'after' | 'replace',
    pageId = 'customer-list',
    requiresPermission: string[] = [],
    shouldRender?: () => boolean,
): void {
    registerDashboardPageBlock({
        id,
        title: id,
        location: {
            pageId,
            column: 'main',
            position: { blockId: 'list-table', order },
        },
        component: ({ context }) => <div data-testid={`page-block-${id}`}>{context.pageId}</div>,
        requiresPermission,
        shouldRender,
    });
}

function registerActionBarItem(id: string, position?: ActionBarItemPosition, pageId = 'customer-list'): void {
    registerDashboardActionBarItem({
        pageId,
        id,
        position,
        component: () => (
            <button type="button" data-testid={`action-bar-${id}`}>
                {id}
            </button>
        ),
    });
}

function renderPageLayout(children: React.ReactNode, { isDesktop = true, pageId = 'customer-list' } = {}) {
    useIsMobileMock.mockReturnValue(!isDesktop);
    const noop = () => undefined;
    const contextValue = {
        settings: {
            displayLanguage: 'en',
            contentLanguage: 'en',
            theme: 'system',
            displayUiExtensionPoints: false,
            mainNavExpanded: true,
            activeChannelId: '',
            devMode: false,
            hasSeenOnboarding: false,
            tableSettings: {},
        },
        settingsStoreIsAvailable: true,
        setDisplayLanguage: noop,
        setDisplayLocale: noop,
        setContentLanguage: noop,
        setTheme: noop,
        setDisplayUiExtensionPoints: noop,
        setMainNavExpanded: noop,
        setActiveChannelId: noop,
        setDevMode: noop,
        setHasSeenOnboarding: noop,
        setTableSettings: () => undefined,
    } as unknown as UserSettingsContextType;

    return renderToStaticMarkup(
        <UserSettingsContext.Provider value={contextValue}>
            <I18nProvider i18n={i18n}>
                <PageContext.Provider value={{ pageId }}>
                    <PageLayout>{children}</PageLayout>
                </PageContext.Provider>
            </I18nProvider>
        </UserSettingsContext.Provider>,
    );
}

function renderActionBar(
    children: React.ReactNode = (
        <ActionBarItem itemId="save-button">
            <button type="button" data-testid="action-bar-save-button">
                Save
            </button>
        </ActionBarItem>
    ),
    { isDesktop = true, pageId = 'customer-list', entity }: { isDesktop?: boolean; pageId?: string; entity?: any } = {},
) {
    useIsMobileMock.mockReturnValue(!isDesktop);
    const noop = () => undefined;
    const contextValue = {
        settings: {
            displayLanguage: 'en',
            contentLanguage: 'en',
            theme: 'system',
            displayUiExtensionPoints: false,
            mainNavExpanded: true,
            activeChannelId: '',
            devMode: false,
            hasSeenOnboarding: false,
            tableSettings: {},
        },
        settingsStoreIsAvailable: true,
        setDisplayLanguage: noop,
        setDisplayLocale: noop,
        setContentLanguage: noop,
        setTheme: noop,
        setDisplayUiExtensionPoints: noop,
        setMainNavExpanded: noop,
        setActiveChannelId: noop,
        setDevMode: noop,
        setHasSeenOnboarding: noop,
        setTableSettings: () => undefined,
    } as unknown as UserSettingsContextType;

    return renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
            <UserSettingsContext.Provider value={contextValue}>
                <PageContext.Provider value={{ pageId, entity }}>
                    <PageActionBar>{children}</PageActionBar>
                </PageContext.Provider>
            </UserSettingsContext.Provider>
        </I18nProvider>,
    );
}

function renderWithOriginal({ isDesktop = true } = {}) {
    return renderPageLayout(
        <PageBlock column="main" blockId="list-table">
            <div data-testid="page-block-original">original</div>
        </PageBlock>,
        { isDesktop },
    );
}

function getRenderedBlockIds(markup: string) {
    return Array.from(markup.matchAll(/data-testid="(page-block-[^"]+)"/g)).map(match => match[1]);
}

function getRenderedActionBarIds(markup: string) {
    return Array.from(markup.matchAll(/data-testid="action-bar-([^"]+)"/g)).map(match => match[1]);
}

describe('PageLayout', () => {
    beforeEach(() => {
        useIsMobileMock.mockReset();
        hasPermissionsMock.mockReset();
        platformPromotionMock.hideAll = true;
        const pageBlockRegistry = globalRegistry.get('dashboardPageBlockRegistry');
        pageBlockRegistry.clear();
        const actionBarItemRegistry = globalRegistry.get('dashboardActionBarItemRegistry');
        actionBarItemRegistry.clear();
    });

    it('renders multiple before/after extension blocks in registration order', () => {
        registerBlock('before-1', 'before');
        registerBlock('before-2', 'before');
        registerBlock('after-1', 'after');

        const markup = renderPageLayout(
            <PageBlock column="main" blockId="list-table">
                <div data-testid="page-block-original">original</div>
            </PageBlock>,
            { isDesktop: true },
        );

        expect(getRenderedBlockIds(markup)).toEqual([
            'page-block-before-1',
            'page-block-before-2',
            'page-block-original',
            'page-block-after-1',
        ]);
    });

    it('replaces original block when replacement extensions are registered', () => {
        registerBlock('replacement-1', 'replace');
        registerBlock('replacement-2', 'replace');

        const markup = renderPageLayout(
            <PageBlock column="main" blockId="list-table">
                <div data-testid="page-block-original">original</div>
            </PageBlock>,
            { isDesktop: true },
        );

        expect(getRenderedBlockIds(markup)).toEqual(['page-block-replacement-1', 'page-block-replacement-2']);
    });

    it('renders extension blocks in mobile layout', () => {
        registerBlock('before-mobile', 'before');
        registerBlock('after-mobile', 'after');

        const markup = renderPageLayout(
            <PageBlock column="main" blockId="list-table">
                <div data-testid="page-block-original">original</div>
            </PageBlock>,
            { isDesktop: false },
        );

        expect(getRenderedBlockIds(markup)).toEqual([
            'page-block-before-mobile',
            'page-block-original',
            'page-block-after-mobile',
        ]);
    });

    it('renders an extension block description below its title', () => {
        registerDashboardPageBlock({
            id: 'described-block',
            title: 'Block title',
            description: 'Supporting description',
            location: {
                pageId: 'customer-list',
                column: 'main',
                position: { blockId: 'list-table', order: 'before' },
            },
            component: () => <div data-testid="page-block-described">content</div>,
        });

        const markup = renderWithOriginal();

        expect(markup).toContain('Block title');
        // The description renders as the card description; its classes belong to the design system.
        expect(markup).toMatch(/data-slot="card-description"[^>]*>Supporting description<\/div>/);
    });

    // A directly-authored full-width block must render inside PageLayout on desktop. Regression:
    // the layout engine only routed the FullWidthPageBlock *type* into the full-width column, so a
    // plain <PageBlock column="full"> matched none of the main/side/full filters and silently vanished.
    it('renders a directly-authored PageBlock with column="full" on desktop', () => {
        const markup = renderPageLayout(
            <PageBlock column="full" blockId="full-block">
                <div data-testid="page-block-full">full</div>
            </PageBlock>,
            { isDesktop: true },
        );

        expect(getRenderedBlockIds(markup)).toEqual(['page-block-full']);
    });

    // OSS-1673 — a page without side blocks shows its main blocks in one centred column.
    it('renders one centred main column and no side column when there are no side blocks', () => {
        const markup = renderPageLayout(
            <>
                <PageBlock column="full" blockId="full-block">
                    <div data-testid="page-block-full">full</div>
                </PageBlock>
                <PageBlock column="main" blockId="main-form">
                    <div data-testid="page-block-main">main</div>
                </PageBlock>
            </>,
        );
        const container = document.createElement('div');
        container.innerHTML = markup;
        const main = container.querySelector('[data-column="main"]');

        expect(container.querySelector('[data-column="side"]')).toBeNull();
        expect(main?.className).toContain('mx-auto');
        expect(main?.querySelector('[data-testid="page-block-main"]')).not.toBeNull();
        expect(main?.querySelector('[data-testid="page-block-full"]')).toBeNull();
    });

    // OSS-1673 — a side block from an extension brings back the two-column layout.
    it('renders the side column when an extension adds a side block', () => {
        registerDashboardPageBlock({
            id: 'extension-side',
            location: { pageId: 'customer-list', column: 'side', position: { blockId: 'main-form', order: 'after' } },
            component: () => <div data-testid="page-block-extension-side">side</div>,
        });
        const markup = renderPageLayout(
            <PageBlock column="main" blockId="main-form">
                <div data-testid="page-block-main">main</div>
            </PageBlock>,
        );
        const container = document.createElement('div');
        container.innerHTML = markup;

        expect(container.querySelector('[data-column="main"]')?.className).not.toContain('mx-auto');
        expect(
            container.querySelector('[data-column="side"] [data-testid="page-block-extension-side"]'),
        ).not.toBeNull();
    });

    it("won't render blocks without required permissions", () => {
        hasPermissionsMock.mockReturnValue(false);

        registerBlock('permission-guard', 'before', 'customer-list', ['permission-2']);

        expect(getRenderedBlockIds(renderWithOriginal())).toEqual(['page-block-original']);
    });

    // #4679 follow-up — when a `replace`-ordered extension block requires a permission the user
    // does not have, the slot is rendered empty instead of falling back to the original child.
    // Root cause: `replacementBlockExists` is computed in page-layout.tsx without consulting
    // `hasPermissions`, so the original block is suppressed even though the replacement is then
    // filtered out by the new permission check at the `ExtensionBlock` resolution site.
    it('falls back to the original block when a replace-ordered extension is denied by permissions', () => {
        hasPermissionsMock.mockReturnValue(false);

        registerBlock('permission-replacement', 'replace', 'customer-list', ['restricted-permission']);

        expect(getRenderedBlockIds(renderWithOriginal())).toEqual(['page-block-original']);
    });

    // Multi-block variant of the regression test above. With the bug present, `replacementBlockExists`
    // would be `true` (any block with `order === 'replace'` triggered it, regardless of permissions),
    // suppressing the original. The expected result `[]` would have failed this assertion.
    it('falls back to the original block when ALL replace-ordered extensions are permission-denied', () => {
        hasPermissionsMock.mockReturnValue(false);

        registerBlock('replacement-1', 'replace', 'customer-list', ['perm-1']);
        registerBlock('replacement-2', 'replace', 'customer-list', ['perm-2']);

        expect(getRenderedBlockIds(renderWithOriginal())).toEqual(['page-block-original']);
    });

    // Documents the mixed-permission case: when at least one replacement is allowed,
    // the original child is suppressed (since a real replacement renders) and only
    // permitted replacements appear. Note: this scenario passes both pre- and post-fix
    // — it covers the per-block JSX gate, not `replacementBlockExists`.
    it('renders only allowed replacements when replace permissions are mixed (original suppressed)', () => {
        hasPermissionsMock.mockImplementation((perms: string[]) => perms.includes('allowed-perm'));

        registerBlock('replacement-allowed', 'replace', 'customer-list', ['allowed-perm']);
        registerBlock('replacement-denied', 'replace', 'customer-list', ['denied-perm']);

        // toEqual is exact — proves replacement-denied is absent AND original is absent
        expect(getRenderedBlockIds(renderWithOriginal())).toEqual(['page-block-replacement-allowed']);
    });

    it('falls back to the original block when a replace-ordered extension shouldRender returns false', () => {
        // Explicit: hasPermissions must return true so that shouldRender is the *only* veto under test.
        // Without this, the post-`mockReset` mock returns undefined (falsy) and the test would pass
        // for the wrong reason if check ordering inside `willBlockRender` were ever changed.
        hasPermissionsMock.mockReturnValue(true);

        registerBlock('replacement-disabled', 'replace', 'customer-list', [], () => false);

        expect(getRenderedBlockIds(renderWithOriginal())).toEqual(['page-block-original']);
    });

    it('renders only the original when both before- and replace-ordered extensions are permission-denied', () => {
        hasPermissionsMock.mockReturnValue(false);

        registerBlock('before-denied', 'before', 'customer-list', ['restricted']);
        registerBlock('replace-denied', 'replace', 'customer-list', ['restricted']);

        expect(getRenderedBlockIds(renderWithOriginal())).toEqual(['page-block-original']);
    });

    it('positions an extension action bar item before another extension item', () => {
        registerActionBarItem('a');
        registerActionBarItem('b', { itemId: 'a', order: 'before' });

        const markup = renderActionBar();

        expect(getRenderedActionBarIds(markup)).toEqual(['b', 'a', 'save-button']);
    });

    it('positions an extension action bar item after another extension item', () => {
        registerActionBarItem('a');
        registerActionBarItem('b', { itemId: 'a', order: 'after' });

        const markup = renderActionBar();

        expect(getRenderedActionBarIds(markup)).toEqual(['a', 'b', 'save-button']);
    });

    it('replaces an extension action bar item with another extension item', () => {
        registerActionBarItem('a');
        registerActionBarItem('b', { itemId: 'a', order: 'replace' });

        const markup = renderActionBar();

        expect(getRenderedActionBarIds(markup)).toEqual(['b', 'save-button']);
    });

    it('keeps inline action bar item positioning behavior', () => {
        registerActionBarItem('b', { itemId: 'save-button', order: 'before' });

        const markup = renderActionBar();

        expect(getRenderedActionBarIds(markup)).toEqual(['b', 'save-button']);
    });

    it('supports positioning relative to a positioned extension action bar item', () => {
        registerActionBarItem('a', { itemId: 'save-button', order: 'before' });
        registerActionBarItem('b', { itemId: 'a', order: 'before' });

        const markup = renderActionBar();

        expect(getRenderedActionBarIds(markup)).toEqual(['b', 'a', 'save-button']);
    });

    it('renders a positioned extension action bar item when its target is missing', () => {
        registerActionBarItem('orphan', { itemId: 'missing', order: 'before' });

        const markup = renderActionBar();

        expect(getRenderedActionBarIds(markup)).toEqual(['save-button', 'orphan']);
    });

    it('renders cyclic positioned extension action bar items without dropping them', () => {
        registerActionBarItem('a', { itemId: 'b', order: 'before' });
        registerActionBarItem('b', { itemId: 'a', order: 'before' });

        const markup = renderActionBar();
        const renderedIds = getRenderedActionBarIds(markup);

        expect(renderedIds).toHaveLength(3);
        expect(renderedIds).toEqual(expect.arrayContaining(['a', 'b', 'save-button']));
    });

    it('demotes primary styling of extension items when the page has its own actions', () => {
        registerActionBarItem('ext-item');

        const markup = renderActionBar();

        expect(markup).toContain('[--primary:var(--secondary)]');
    });

    it('does not demote extension items when the page provides no actions', () => {
        registerActionBarItem('ext-item');

        const markup = renderActionBar(null);

        expect(markup).not.toContain('[--primary:var(--secondary)]');
    });

    it('does not demote an extension item that replaces the page action', () => {
        registerActionBarItem('replacement', { itemId: 'save-button', order: 'replace' });

        const markup = renderActionBar();

        expect(getRenderedActionBarIds(markup)).toEqual(['replacement']);
        expect(markup).not.toContain('[--primary:var(--secondary)]');
    });

    // OSS-891: one card for the locked Platform blocks of a page, at the bottom of its column
    it('renders one locked Platform card at the bottom of the column with most locked blocks', () => {
        platformPromotionMock.hideAll = false;
        hasPermissionsMock.mockReturnValue(true);

        const markup = renderPageLayout(
            <>
                <PageBlock column="side" blockId="state">
                    <div data-testid="page-block-state">state</div>
                </PageBlock>
                <PageBlock column="main" blockId="order-table">
                    <div data-testid="page-block-order-table">lines</div>
                </PageBlock>
            </>,
            { pageId: 'order-detail' },
        );

        expect(markup.match(/data-testid="platform-promotion-page-card"/g)).toHaveLength(1);
        const sideColumn = markup.slice(markup.indexOf('data-column="side"'));
        expect(sideColumn.indexOf('page-block-state')).toBeLessThan(
            sideColumn.indexOf('platform-promotion-page-card'),
        );
        expect(markup.indexOf('page-block-order-table')).toBeLessThan(
            markup.indexOf('data-column="side"'),
        );
    });

    it('renders no locked Platform card when all locked items are hidden', () => {
        hasPermissionsMock.mockReturnValue(true);

        const markup = renderWithOriginal();
        const orderMarkup = renderPageLayout(<PageBlock column="main" blockId="x" />, {
            pageId: 'order-detail',
        });

        expect(markup).not.toContain('platform-promotion-page-card');
        expect(orderMarkup).not.toContain('platform-promotion-page-card');
    });

    it('adds the action menu of a page with locked Platform actions', () => {
        hasPermissionsMock.mockReturnValue(true);
        expect(renderActionBar(undefined, { pageId: 'product-detail' })).not.toContain(
            'action-bar-dropdown-trigger',
        );

        platformPromotionMock.hideAll = false;
        expect(renderActionBar(undefined, { pageId: 'product-detail' })).toContain(
            'action-bar-dropdown-trigger',
        );
        expect(renderActionBar(undefined, { pageId: 'customer-list' })).not.toContain(
            'action-bar-dropdown-trigger',
        );
    });

    // OSS-1238 — the entity info sits in the one ⋯ menu instead of its own header button
    it('shows one ⋯ menu for the entity info, with no separate info button', () => {
        hasPermissionsMock.mockReturnValue(true);
        const withoutEntity = renderActionBar(undefined, { pageId: 'product-detail' });
        const withEntity = renderActionBar(undefined, {
            pageId: 'product-detail',
            entity: { id: '1', createdAt: '2026-01-01', updatedAt: '2026-01-02' },
        });

        expect(withoutEntity).not.toContain('action-bar-dropdown-trigger');
        expect(withEntity.match(/data-testid="action-bar-dropdown-trigger"/g)).toHaveLength(1);
        expect(withEntity).toContain('aria-label="More actions"');
        expect(withEntity).not.toContain('entity-info-trigger');
    });
});

function renderPage(children: React.ReactNode) {
    useIsMobileMock.mockReturnValue(false);
    const contextValue = {
        settings: { devMode: false, displayUiExtensionPoints: false },
    } as unknown as UserSettingsContextType;
    return renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
            <UserSettingsContext.Provider value={contextValue}>
                <Page pageId="customer-list">{children}</Page>
            </UserSettingsContext.Provider>
        </I18nProvider>,
    );
}

// OSS-1681 — the last breadcrumb names the page, so the page title is not shown
describe('Page title', () => {
    beforeEach(() => {
        hasPermissionsMock.mockReturnValue(true);
        globalRegistry.get('dashboardActionBarItemRegistry').clear();
    });

    it('renders the title as one visually hidden h1 with the page-heading test id', () => {
        const markup = renderPage(<PageTitle>Customers</PageTitle>);

        expect(markup.match(/<h1\b/g)).toHaveLength(1);
        expect(markup).toMatch(/<h1[^>]*class="[^"]*\bsr-only\b[^"]*"[^>]*>Customers<\/h1>/);
        expect(markup).toContain('data-testid="page-heading"');
    });

    it('renders no header row when the page has no action bar', () => {
        const withoutActions = renderPage(<PageTitle>Customers</PageTitle>);
        const withActions = renderPage([
            <PageTitle key="title">Customers</PageTitle>,
            <PageActionBar key="actions">
                <ActionBarItem itemId="save-button">
                    <button type="button">Save</button>
                </ActionBarItem>
            </PageActionBar>,
        ]);

        expect(withoutActions).not.toContain('data-slot="page-header"');
        expect(withActions).toContain('data-slot="page-header"');
    });
});

// OSS-1682 — the page actions render in the header bar, outside the page form
describe('Page actions in the header bar', () => {
    beforeEach(() => {
        hasPermissionsMock.mockReturnValue(true);
        useIsMobileMock.mockReturnValue(false);
        globalRegistry.get('dashboardActionBarItemRegistry').clear();
    });

    function FormPage({ onSubmit }: Readonly<{ onSubmit: () => void }>) {
        const form = useForm({ defaultValues: { name: '' } });
        return (
            <Page
                pageId="customer-detail"
                form={form}
                submitHandler={(event: React.FormEvent) => {
                    event.preventDefault();
                    onSubmit();
                }}
            >
                <PageTitle>Customer</PageTitle>
                <PageActionBar>
                    <ActionBarItem itemId="save-button">
                        <button type="submit" data-testid="save">
                            Save
                        </button>
                    </ActionBarItem>
                </PageActionBar>
                <input name="name" />
            </Page>
        );
    }

    it('renders the actions into the slot and links the submit button to the page form', async () => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        const slot = document.createElement('div');
        const host = document.createElement('div');
        document.body.append(slot, host);
        const onSubmit = vi.fn();
        const contextValue = {
            settings: { devMode: false, displayUiExtensionPoints: false },
        } as unknown as UserSettingsContextType;
        const root = createRoot(host);

        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <UserSettingsContext.Provider value={contextValue}>
                        <PageActionsSlotContext.Provider value={slot}>
                            <FormPage onSubmit={onSubmit} />
                        </PageActionsSlotContext.Provider>
                    </UserSettingsContext.Provider>
                </I18nProvider>,
            );
        });

        const form = host.querySelector('form');
        const button = slot.querySelector<HTMLButtonElement>('[data-testid="save"]');
        expect(form?.id).toBeTruthy();
        expect(button).not.toBeNull();
        expect(form?.contains(button)).toBe(false);
        expect(host.querySelector('[data-slot="page-header"]')).toBeNull();
        expect(button?.getAttribute('form')).toBe(form?.id);
        expect(button?.form).toBe(form);

        await act(async () => {
            button?.click();
        });
        expect(onSubmit).toHaveBeenCalledTimes(1);

        await act(async () => root.unmount());
        slot.remove();
        host.remove();
    });

    // OSS-1702 — while the next route loads, the hidden page's actions leave the header.
    it('hides and unlinks the actions while the page is hidden by a loading route', async () => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        const slot = document.createElement('div');
        const host = document.createElement('div');
        document.body.append(slot, host);
        const onSubmit = vi.fn();
        const contextValue = {
            settings: { devMode: false, displayUiExtensionPoints: false },
        } as unknown as UserSettingsContextType;
        const pending = new Promise<never>(() => undefined);
        function NextPage(): React.ReactNode {
            return React.use(pending);
        }
        const tree = (loading: boolean) => (
            <I18nProvider i18n={i18n}>
                <UserSettingsContext.Provider value={contextValue}>
                    <PageActionsSlotContext.Provider value={slot}>
                        <React.Suspense fallback={<div data-testid="pending" />}>
                            <FormPage onSubmit={onSubmit} />
                            {loading && <NextPage />}
                        </React.Suspense>
                    </PageActionsSlotContext.Provider>
                </UserSettingsContext.Provider>
            </I18nProvider>
        );
        const root = createRoot(host);
        await act(async () => root.render(tree(false)));
        const container = slot.querySelector<HTMLElement>('[data-slot="page-actions"]');
        const button = slot.querySelector<HTMLButtonElement>('[data-testid="save"]');
        expect(container?.style.display).toBe('');

        await act(async () => root.render(tree(true)));
        expect(host.querySelector('[data-testid="pending"]')).not.toBeNull();
        expect(container?.style.display).toBe('none');
        expect(container?.inert).toBe(true);
        expect(button?.hasAttribute('form')).toBe(false);
        await act(async () => {
            button?.click();
        });
        expect(onSubmit).not.toHaveBeenCalled();

        await act(async () => root.render(tree(false)));
        expect(container?.style.display).toBe('');
        expect(container?.inert).toBe(false);
        expect(button?.getAttribute('form')).toBe(host.querySelector('form')?.id);

        await act(async () => root.unmount());
        slot.remove();
        host.remove();
    });
});
