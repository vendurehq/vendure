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
import { globalRegistry } from '../registry/global-registry.js';

import { ActionBarItem } from './action-bar-item-wrapper.js';
import { registerDashboardActionBarItem, registerDashboardPageBlock } from './layout-extensions.js';
import { PageActionsSlotContext } from './page-actions-slot-context.js';
import {
    CustomFieldsPageBlock,
    FullWidthPageBlock,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
} from './page-layout.js';
import { PageContext } from './page-provider.js';

const useIsMobileMock = vi.hoisted(() => vi.fn(() => false));
const hasPermissionsMock = vi.hoisted(() => vi.fn((_perms: string[]) => true));
const permissionsMock = vi.hoisted(() => ({ loaded: true }));

vi.mock('@/vdb/components/shared/navigation-confirmation.js', () => ({
    NavigationConfirmation: () => null,
}));

vi.mock('@/vdb/hooks/use-mobile.js', () => ({
    useIsMobile: useIsMobileMock,
}));

vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({
        hasPermissions: hasPermissionsMock,
        permissionsLoaded: permissionsMock.loaded,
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
            activeScope: undefined,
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
        setActiveScope: noop,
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
    {
        isDesktop = true,
        pageId = 'customer-list',
        entity,
    }: { isDesktop?: boolean; pageId?: string; entity?: any } = {},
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
            activeScope: undefined,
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
        setActiveScope: noop,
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
            location: {
                pageId: 'customer-list',
                column: 'side',
                position: { blockId: 'main-form', order: 'after' },
            },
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

    // Without it, the buttons before the ⋯ menu move when the permissions load.
    it('holds the place of the ⋯ menu until the permissions load', () => {
        registerDashboardActionBarItem({
            id: 'rebuild',
            pageId: 'product-list',
            type: 'dropdown',
            requiresPermission: 'UpdateCatalog',
            component: () => null,
        });
        const holdsPlace = (markup: string) => /<span[^>]*\binvisible\b[^>]*inert/.test(markup);
        hasPermissionsMock.mockReturnValue(false);

        permissionsMock.loaded = false;
        const loading = renderActionBar(undefined, { pageId: 'product-list' });
        const loadingWithoutItems = renderActionBar(undefined, { pageId: 'customer-list' });
        permissionsMock.loaded = true;
        const denied = renderActionBar(undefined, { pageId: 'product-list' });

        expect(holdsPlace(loading)).toBe(true);
        expect(loading).not.toContain('action-bar-dropdown-trigger');
        expect(holdsPlace(loadingWithoutItems)).toBe(false);
        expect(holdsPlace(denied)).toBe(false);
    });
});

// OSS-1956 — a FullWidthPageBlock renders without a blockId, and a block without an ID is never
// the target of an extension block.
describe('PageLayout blocks without an ID', () => {
    beforeEach(() => {
        useIsMobileMock.mockReset();
        hasPermissionsMock.mockReset();
        hasPermissionsMock.mockReturnValue(true);
        globalRegistry.get('dashboardPageBlockRegistry').clear();
        globalRegistry.get('dashboardActionBarItemRegistry').clear();
    });

    // On desktop: the column of each `page-block-*` element. Full-width blocks are outside both columns.
    function getBlockColumns(markup: string) {
        const container = document.createElement('div');
        container.innerHTML = markup;
        return Object.fromEntries(
            Array.from(container.querySelectorAll('[data-testid^="page-block-"]'), element => [
                element.getAttribute('data-testid'),
                element.closest('[data-column]')?.getAttribute('data-column') ?? 'full',
            ]),
        );
    }

    function registerExtensionBlock(
        id: string,
        position: { blockId: string; order: 'before' | 'after' | 'replace' },
    ) {
        registerDashboardPageBlock({
            id,
            location: { pageId: 'customer-list', column: 'main', position },
            component: () => <div data-testid={`page-block-${id}`}>{id}</div>,
        });
    }

    it.each([
        [
            'without a blockId prop',
            <FullWidthPageBlock>
                <p data-testid="page-block-full">Full</p>
            </FullWidthPageBlock>,
        ],
        [
            'with only a React key',
            <FullWidthPageBlock key="full">
                <p data-testid="page-block-full">Full</p>
            </FullWidthPageBlock>,
        ],
    ])('renders a FullWidthPageBlock %s as a direct child', (_, block) => {
        const desktop = renderPageLayout(block, { isDesktop: true });
        expect(getRenderedBlockIds(desktop)).toEqual(['page-block-full']);
        expect(getBlockColumns(desktop)).toEqual({ 'page-block-full': 'full' });

        expect(getRenderedBlockIds(renderPageLayout(block, { isDesktop: false }))).toEqual([
            'page-block-full',
        ]);
    });

    it('renders FullWidthPageBlocks with and without an ID in a fragment of a mixed page', () => {
        const page = (
            <>
                <PageBlock column="main" blockId="above">
                    <p data-testid="page-block-above">Above</p>
                </PageBlock>
                <FullWidthPageBlock>
                    <p data-testid="page-block-no-id">No ID</p>
                </FullWidthPageBlock>
                <FullWidthPageBlock key="keyed">
                    <p data-testid="page-block-key-only">Key only</p>
                </FullWidthPageBlock>
                <FullWidthPageBlock blockId="explicit">
                    <p data-testid="page-block-explicit">Explicit</p>
                </FullWidthPageBlock>
                <FullWidthPageBlock blockId={undefined}>
                    <p data-testid="page-block-undefined-id">Undefined ID</p>
                </FullWidthPageBlock>
                <PageBlock column="side" blockId="side">
                    <p data-testid="page-block-side">Side</p>
                </PageBlock>
            </>
        );
        const fullWidth = [
            'page-block-no-id',
            'page-block-key-only',
            'page-block-explicit',
            'page-block-undefined-id',
        ];

        const desktop = renderPageLayout(page, { isDesktop: true });
        expect(getRenderedBlockIds(desktop)).toEqual([...fullWidth, 'page-block-above', 'page-block-side']);
        expect(getBlockColumns(desktop)).toEqual({
            ...Object.fromEntries(fullWidth.map(id => [id, 'full'])),
            'page-block-above': 'main',
            'page-block-side': 'side',
        });

        expect(getRenderedBlockIds(renderPageLayout(page, { isDesktop: false }))).toEqual([
            'page-block-above',
            ...fullWidth,
            'page-block-side',
        ]);
    });

    it('does not render a same-named unrelated component or a plain element', () => {
        const unrelated = {
            FullWidthPageBlock: ({ children }: { children?: React.ReactNode }) => (
                <section>{children}</section>
            ),
        };
        expect(unrelated.FullWidthPageBlock.name).toBe(FullWidthPageBlock.name);

        for (const isDesktop of [true, false]) {
            const markup = renderPageLayout(
                <>
                    <unrelated.FullWidthPageBlock>
                        <p data-testid="page-block-same-name">Same name</p>
                    </unrelated.FullWidthPageBlock>
                    <p data-testid="page-block-plain-tag">Plain tag</p>
                    <FullWidthPageBlock blockId="explicit">
                        <p data-testid="page-block-explicit">Explicit</p>
                    </FullWidthPageBlock>
                </>,
                { isDesktop },
            );
            expect(getRenderedBlockIds(markup)).toEqual(['page-block-explicit']);
        }
    });

    it('positions extension blocks only at blocks with an ID', async () => {
        registerBlock('before', 'before');
        registerBlock('after', 'after');
        registerExtensionBlock('replacement', { blockId: 'replaced', order: 'replace' });
        // An empty string is an explicit ID. Only a missing ID prevents a match.
        registerExtensionBlock('empty-id-after', { blockId: '', order: 'after' });
        registerExtensionBlock('custom-fields-before', { blockId: 'custom-fields', order: 'before' });
        for (const order of ['before', 'replace', 'after'] as const) {
            registerDashboardPageBlock({
                id: `untargeted-${order}`,
                location: {
                    pageId: 'customer-list',
                    column: 'main',
                    // @ts-expect-error an untyped extension can leave out the block it targets
                    position: { order },
                },
                component: () => <div data-testid={`page-block-untargeted-${order}`}>{order}</div>,
            });
        }
        const { createFormControl } = await import('react-hook-form');
        const { control } = createFormControl({});

        const markup = renderPageLayout(
            <>
                <PageBlock column="main">
                    <p data-testid="page-block-unnamed-main">Unnamed main</p>
                </PageBlock>
                <PageBlock column="side">
                    <p data-testid="page-block-unnamed-side">Unnamed side</p>
                </PageBlock>
                <FullWidthPageBlock>
                    <p data-testid="page-block-no-id">No ID</p>
                </FullWidthPageBlock>
                <PageBlock column="main" blockId="list-table">
                    <div data-testid="page-block-original">original</div>
                </PageBlock>
                <PageBlock column="main" blockId="replaced">
                    <p data-testid="page-block-replaced">Replaced</p>
                </PageBlock>
                <PageBlock column="main" blockId="">
                    <p data-testid="page-block-empty-id">Empty ID</p>
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="Customer" control={control} />
            </>,
            { isDesktop: false },
        );

        expect(getRenderedBlockIds(markup)).toEqual([
            'page-block-unnamed-main',
            'page-block-unnamed-side',
            'page-block-no-id',
            'page-block-before',
            'page-block-original',
            'page-block-after',
            'page-block-replacement',
            'page-block-empty-id',
            'page-block-empty-id-after',
            'page-block-custom-fields-before',
        ]);
    });

    it('finds a FullWidthPageBlock from another copy of the module by its marker, not its name', async () => {
        // A second instance of this one module. Its imports, the contexts among them, stay shared.
        const loaders = import.meta.glob<typeof import('./page-layout.js')>('./page-layout.tsx', {
            query: '?full-width-copy',
        });
        const copy = await loaders['./page-layout.tsx']();
        expect(copy.FullWidthPageBlock).not.toBe(FullWidthPageBlock);

        registerExtensionBlock('custom-fields-replacement', { blockId: 'custom-fields', order: 'replace' });
        const { createFormControl } = await import('react-hook-form');
        const { control } = createFormControl({});
        const nameDescriptor = Object.getOwnPropertyDescriptor(copy.FullWidthPageBlock, 'name');
        try {
            // A minified build can give the copy any name, also the name of CustomFieldsPageBlock here.
            for (const name of ['e', CustomFieldsPageBlock.name]) {
                Object.defineProperty(copy.FullWidthPageBlock, 'name', { value: name });
                const page = (
                    <>
                        <copy.FullWidthPageBlock>
                            <p data-testid="page-block-copy-no-id">Copy without ID</p>
                        </copy.FullWidthPageBlock>
                        <copy.FullWidthPageBlock blockId="copy-explicit">
                            <p data-testid="page-block-copy-explicit">Copy with ID</p>
                        </copy.FullWidthPageBlock>
                        <PageBlock column="main" blockId="custom-fields">
                            <p data-testid="page-block-custom-fields-target">Replaced</p>
                        </PageBlock>
                        <CustomFieldsPageBlock column="main" entityType="Customer" control={control} />
                        <copy.CustomFieldsPageBlock column="main" entityType="Customer" control={control} />
                    </>
                );
                // The explicit target and both CustomFieldsPageBlocks are replaced.
                const expected = [
                    'page-block-copy-no-id',
                    'page-block-copy-explicit',
                    ...Array(3).fill('page-block-custom-fields-replacement'),
                ];

                const desktop = renderPageLayout(page, { isDesktop: true });
                expect(getRenderedBlockIds(desktop)).toEqual(expected);
                expect(getBlockColumns(desktop)).toEqual({
                    'page-block-copy-no-id': 'full',
                    'page-block-copy-explicit': 'full',
                    'page-block-custom-fields-replacement': 'main',
                });
                expect(getRenderedBlockIds(renderPageLayout(page, { isDesktop: false }))).toEqual(expected);
            }
        } finally {
            if (nameDescriptor) {
                Object.defineProperty(copy.FullWidthPageBlock, 'name', nameDescriptor);
            }
        }
        expect(copy.FullWidthPageBlock.name).toBe('FullWidthPageBlock');
        expect(FullWidthPageBlock.name).toBe('FullWidthPageBlock');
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
