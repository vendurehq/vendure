import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UserSettingsContext, type UserSettingsContextType } from '../../providers/user-settings.js';
import type { ActionBarItemPosition } from '../extension-api/types/layout.js';
import { globalRegistry } from '../registry/global-registry.js';
import { ActionBarItem } from './action-bar-item-wrapper.js';
import { registerDashboardActionBarItem, registerDashboardPageBlock } from './layout-extensions.js';
import { PageActionBar, PageBlock, PageLayout } from './page-layout.js';
import { PageContext } from './page-provider.js';

const useIsMobileMock = vi.hoisted(() => vi.fn(() => false));
const useCopyToClipboardMock = vi.hoisted(() => vi.fn(() => [null, vi.fn()]));
const hasPermissionsMock = vi.hoisted(() => vi.fn((_perms: string[]) => true));

vi.mock('@/vdb/hooks/use-mobile.js', () => ({
    useIsMobile: useIsMobileMock,
}));

vi.mock('@uidotdev/usehooks', () => ({
    useCopyToClipboard: useCopyToClipboardMock,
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

function createPageLayout(children: React.ReactNode) {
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
        setWidgetLayout: noop,
    } as UserSettingsContextType;

    return (
        <UserSettingsContext.Provider value={contextValue}>
            <PageContext.Provider value={{ pageId: 'customer-list' }}>
                <PageLayout>{children}</PageLayout>
            </PageContext.Provider>
        </UserSettingsContext.Provider>
    );
}

function renderPageLayout(children: React.ReactNode, { isDesktop = true } = {}) {
    useIsMobileMock.mockReturnValue(!isDesktop);
    return renderToStaticMarkup(createPageLayout(children));
}

function renderActionBar(
    children: React.ReactNode = (
        <ActionBarItem itemId="save-button">
            <button type="button" data-testid="action-bar-save-button">
                Save
            </button>
        </ActionBarItem>
    ),
    { isDesktop = true } = {},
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
        setWidgetLayout: noop,
    } as UserSettingsContextType;

    return renderToStaticMarkup(
        <UserSettingsContext.Provider value={contextValue}>
            <PageContext.Provider value={{ pageId: 'customer-list' }}>
                <PageActionBar>{children}</PageActionBar>
            </PageContext.Provider>
        </UserSettingsContext.Provider>,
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
        useCopyToClipboardMock.mockReset();
        useCopyToClipboardMock.mockReturnValue([null, vi.fn()]);
        hasPermissionsMock.mockReset();
        const pageBlockRegistry = globalRegistry.get('dashboardPageBlockRegistry');
        pageBlockRegistry.clear();
        const actionBarItemRegistry = globalRegistry.get('dashboardActionBarItemRegistry');
        actionBarItemRegistry.clear();
    });

    // #6659 — resizing the dashboard should preserve unsaved edits.
    it('keeps an edited field mounted when crossing the mobile breakpoint', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const container = document.createElement('div');
        const root = createRoot(container);
        const render = async (isMobile: boolean) => {
            useIsMobileMock.mockReturnValue(isMobile);
            await act(async () => {
                root.render(
                    createPageLayout(
                        <PageBlock column="main" blockId="stock-note">
                            <input aria-label="Stock note" />
                        </PageBlock>,
                    ),
                );
            });
        };

        try {
            await render(false);
            const input = container.querySelector('input')!;
            input.value = 'Recount stock before dispatch';

            await render(true);
            expect(container.querySelector('input')?.value).toBe('Recount stock before dispatch');
            expect(container.querySelector('input')).toBe(input);

            await render(false);
            expect(container.querySelector('input')?.value).toBe('Recount stock before dispatch');
            expect(container.querySelector('input')).toBe(input);
        } finally {
            await act(async () => root.unmount());
            vi.unstubAllGlobals();
        }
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
        expect(markup).toContain(
            'data-slot="card-description" class="text-muted-foreground text-sm">Supporting description</div>',
        );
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

    // #6036 — plugin actions must remain reachable alongside the primary action on mobile.
    it('keeps extension buttons in their configured order on mobile', () => {
        registerActionBarItem('before', { itemId: 'save-button', order: 'before' });
        registerActionBarItem('after', { itemId: 'save-button', order: 'after' });

        const markup = renderActionBar(
            [
                <ActionBarItem key="secondary" itemId="secondary">
                    <button data-testid="action-bar-secondary">Secondary</button>
                </ActionBarItem>,
                <ActionBarItem key="save" itemId="save-button">
                    <button data-testid="action-bar-save-button">Save</button>
                </ActionBarItem>,
                <button key="plain" data-testid="action-bar-plain">
                    Plain action
                </button>,
            ],
            { isDesktop: false },
        );

        expect(getRenderedActionBarIds(markup)).toEqual(['before', 'save-button', 'after']);
    });

    // #6036 — pages with only extension actions must retain every button on mobile.
    it('keeps all extension buttons on mobile when there are no inline actions', () => {
        registerActionBarItem('first');
        registerActionBarItem('second');

        expect(getRenderedActionBarIds(renderActionBar(null, { isDesktop: false }))).toEqual([
            'first',
            'second',
        ]);
    });

    // #6036 — replacing the primary action must not hide other extension buttons.
    it('keeps replacement and additional extension buttons on mobile', () => {
        registerActionBarItem('replacement', { itemId: 'save-button', order: 'replace' });
        registerActionBarItem('extra', { itemId: 'replacement', order: 'after' });

        expect(getRenderedActionBarIds(renderActionBar(undefined, { isDesktop: false }))).toEqual([
            'replacement',
            'extra',
        ]);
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

    // #6036 — a plugin button on a page with a primary action must still render on mobile
    it('renders an extension action bar item next to the primary action on mobile', () => {
        registerActionBarItem('send-order');

        const desktopIds = getRenderedActionBarIds(renderActionBar(undefined, { isDesktop: true }));
        const mobileIds = getRenderedActionBarIds(renderActionBar(undefined, { isDesktop: false }));

        expect(mobileIds).toEqual(expect.arrayContaining(['save-button', 'send-order']));
        expect(mobileIds).toEqual(desktopIds);
    });

    // #6036 — on a page with no inline actions, every plugin button must render on mobile
    it('renders every extension action bar item on mobile when the page has no inline actions', () => {
        registerActionBarItem('generate-image');
        registerActionBarItem('export-assets');

        const markup = renderActionBar(null, { isDesktop: false });

        expect(getRenderedActionBarIds(markup)).toEqual(['generate-image', 'export-assets']);
    });

    // #6036 — core's secondary inline actions stay hidden on mobile
    it('hides secondary inline actions on mobile while keeping the primary action', () => {
        const markup = renderActionBar(
            [
                <ActionBarItem key="secondary" itemId="secondary">
                    <button type="button" data-testid="action-bar-secondary">
                        Secondary
                    </button>
                </ActionBarItem>,
                <ActionBarItem key="save" itemId="save-button">
                    <button type="button" data-testid="action-bar-save-button">
                        Save
                    </button>
                </ActionBarItem>,
            ],
            { isDesktop: false },
        );

        expect(getRenderedActionBarIds(markup)).toEqual(['save-button']);
    });
});
