import { i18n as globalI18n, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { FormProvider, useForm } from 'react-hook-form';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { TranslatableFormFieldWrapper } from '../../components/shared/translatable-form-field.js';
import { ServerConfigContext, type ServerConfig } from '../../providers/server-config.js';
import { UserSettingsContext, type UserSettingsContextType } from '../../providers/user-settings.js';
import type { ActionBarItemPosition } from '../extension-api/types/layout.js';
import { DetailPageSkeletonBlocks } from '../page/detail-page-skeleton.js';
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

// The real form needs many providers. These tests only need a field in the custom fields block.
vi.mock('@/vdb/components/shared/custom-fields-form.js', () => ({
    CustomFieldsForm: ({ entityType }: { entityType: string }) => <input name={`custom-${entityType}`} />,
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

// The page's content language, which `setContentLanguage` changes for every component that reads it
const contentLanguagesMock = vi.hoisted(() => {
    const listeners = new Set<() => void>();
    const mock = {
        languages: [
            { code: 'de', label: 'German' },
            { code: 'en', label: 'English' },
        ],
        contentLanguage: 'en',
        setContentLanguage: (language: string) => {
            mock.contentLanguage = language;
            listeners.forEach(listener => listener());
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
    return mock;
});

vi.mock('@/vdb/hooks/use-content-languages.js', async () => {
    const { useSyncExternalStore } = await import('react');
    return {
        useContentLanguages: () => {
            const contentLanguage = useSyncExternalStore(
                contentLanguagesMock.subscribe,
                () => contentLanguagesMock.contentLanguage,
            );
            return { ...contentLanguagesMock, contentLanguage };
        },
    };
});

vi.mock('@/vdb/hooks/use-scope.js', () => ({ useScope: () => ({}) }));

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

    // OSS-1934 — a focused field must not lose its element when the layout changes around it.
    describe('when the layout changes while a field has focus', () => {
        let host: HTMLElement;
        let root: ReturnType<typeof createRoot>;
        let showExtension: boolean;

        beforeEach(() => {
            (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
            hasPermissionsMock.mockReturnValue(true);
            showExtension = false;
            host = document.createElement('div');
            document.body.append(host);
            root = createRoot(host);
        });

        afterEach(async () => {
            await act(async () => root.unmount());
            host.remove();
        });

        function registerExtension(
            column: 'main' | 'side' | 'full',
            position: { blockId: string; order: 'before' | 'after' | 'replace' },
        ) {
            registerDashboardPageBlock({
                id: 'extension',
                location: {
                    pageId: 'role-detail',
                    column,
                    position,
                },
                component: () => <input name="extension" />,
                shouldRender: () => showExtension,
            });
        }

        const renderAt = (isMobile: boolean, page: React.ReactNode) =>
            act(async () => {
                useIsMobileMock.mockReturnValue(isMobile);
                const contextValue = {
                    settings: { devMode: false, displayUiExtensionPoints: false },
                } as unknown as UserSettingsContextType;
                root.render(
                    <I18nProvider i18n={i18n}>
                        <UserSettingsContext.Provider value={contextValue}>
                            <PageContext.Provider value={{ pageId: 'role-detail' }}>
                                {page}
                            </PageContext.Provider>
                        </UserSettingsContext.Provider>
                    </I18nProvider>,
                );
            });

        const block = (name: string, column: 'main' | 'side' | 'full' = 'main') => (
            <PageBlock column={column} blockId={name}>
                <input name={name} />
            </PageBlock>
        );

        const fieldNames = (selector = '') =>
            Array.from(host.querySelectorAll<HTMLInputElement>(`${selector} input`), input => input.name);

        function editField(name: string) {
            const field = host.querySelector<HTMLInputElement>(`input[name="${name}"]`);
            if (!field) {
                throw new Error(`No field ${name}`);
            }
            field.value = 'unsaved';
            field.focus();
            return () => {
                // Without a key, React could reuse the element for the field of another block.
                expect(host.querySelector(`input[name="${name}"]`)).toBe(field);
                expect(document.activeElement).toBe(field);
                expect(field.value).toBe('unsaved');
            };
        }

        const mainPage = (conditional: React.ReactNode = null) => (
            <PageLayout>
                {block('first')}
                {conditional}
                <>{block('in-fragment')}</>
                {block('last')}
            </PageLayout>
        );

        it.each(['first', 'extension', 'in-fragment', 'last'])(
            'keeps the %s field of a page with only main blocks across the mobile breakpoint',
            async name => {
                registerExtension('main', { blockId: 'first', order: 'before' });
                showExtension = true;
                await renderAt(true, mainPage());
                const expectFieldKept = editField(name);

                for (const isMobile of [false, true, false, true]) {
                    await renderAt(isMobile, mainPage());
                    expect(fieldNames()).toEqual(['extension', 'first', 'in-fragment', 'last']);
                    expect(fieldNames('[data-column="main"]')).toHaveLength(isMobile ? 0 : 4);
                    expectFieldKept();
                }
            },
        );

        it.each([
            { column: 'side', entry: 'loaded on mobile' },
            { column: 'full', entry: 'loaded on mobile' },
            { column: 'side', entry: 'resized to mobile' },
            { column: 'full', entry: 'resized to mobile' },
        ] as const)(
            'keeps a main field on mobile when a $column block comes and goes ($entry)',
            async ({ column, entry }) => {
                // Both new blocks come after the field
                registerExtension(column, { blockId: 'last', order: 'after' });
                if (entry === 'resized to mobile') {
                    await renderAt(false, mainPage());
                }
                await renderAt(true, mainPage());
                const expectFieldKept = editField('first');

                for (const visible of [true, false, true]) {
                    showExtension = visible;
                    await renderAt(true, mainPage(visible && block('conditional', column)));
                    expect(fieldNames()).toEqual(
                        visible
                            ? ['first', 'conditional', 'in-fragment', 'last', 'extension']
                            : ['first', 'in-fragment', 'last'],
                    );
                    expectFieldKept();
                }

                // The new blocks go to their own column on desktop.
                await renderAt(false, mainPage(block('conditional', column)));
                expect(fieldNames('[data-column="main"]')).toEqual(['first', 'in-fragment', 'last']);
                await renderAt(true, mainPage(block('conditional', column)));
                expect(fieldNames()).toEqual(['first', 'conditional', 'in-fragment', 'last', 'extension']);
            },
        );

        const fullWidthPage = (conditional: React.ReactNode = null) => (
            <PageLayout>
                {block('first', 'full')}
                {conditional}
                <>{block('in-fragment', 'full')}</>
                {block('last', 'full')}
            </PageLayout>
        );

        it.each(['first', 'extension', 'in-fragment', 'last'])(
            'keeps the %s field of a page with only full-width blocks across the mobile breakpoint',
            async name => {
                registerExtension('full', { blockId: 'first', order: 'before' });
                showExtension = true;
                await renderAt(true, fullWidthPage());
                const expectFieldKept = editField(name);

                for (const isMobile of [false, true, false, true]) {
                    await renderAt(isMobile, fullWidthPage());
                    expect(fieldNames()).toEqual(['extension', 'first', 'in-fragment', 'last']);
                    // The empty main column stays a desktop element
                    expect(host.querySelectorAll('[data-column="main"]')).toHaveLength(isMobile ? 0 : 1);
                    expect(fieldNames('[data-column="main"]')).toEqual([]);
                    expectFieldKept();
                }
            },
        );

        it.each([
            { column: 'main', isMobile: true },
            { column: 'side', isMobile: true },
            { column: 'main', isMobile: false },
            { column: 'side', isMobile: false },
        ] as const)(
            'keeps a full-width field when a $column block comes and goes after a resize (mobile: $isMobile)',
            async ({ column, isMobile }) => {
                await renderAt(!isMobile, fullWidthPage());
                const expectFieldKept = editField('first');
                await renderAt(isMobile, fullWidthPage());
                expectFieldKept();

                for (const visible of [true, false, true]) {
                    await renderAt(isMobile, fullWidthPage(visible && block('conditional', column)));
                    const full = ['first', 'in-fragment', 'last'];
                    expect(fieldNames()).toEqual(
                        !visible
                            ? full
                            : isMobile
                              ? ['first', 'conditional', 'in-fragment', 'last']
                              : [...full, 'conditional'],
                    );
                    expectFieldKept();
                }
            },
        );

        const emptyPage = <PageLayout>{null}</PageLayout>;
        const mixedPage = (
            <PageLayout>
                {block('full', 'full')}
                {block('main')}
                {block('side', 'side')}
            </PageLayout>
        );

        it.each(
            [
                { before: 'no', beforePage: emptyPage, after: 'full-width', afterPage: fullWidthPage() },
                { before: 'main', beforePage: mainPage(), after: 'full-width', afterPage: fullWidthPage() },
                { before: 'mixed', beforePage: mixedPage, after: 'full-width', afterPage: fullWidthPage() },
                { before: 'mixed', beforePage: mixedPage, after: 'main', afterPage: mainPage() },
                { before: 'full-width', beforePage: fullWidthPage(), after: 'main', afterPage: mainPage() },
            ].flatMap(pages => [true, false].map(isMobile => ({ ...pages, isMobile }))),
        )(
            'keeps a field when $after blocks follow $before blocks on an empty page (mobile: $isMobile)',
            async ({ beforePage, afterPage, isMobile }) => {
                for (const round of [1, 2]) {
                    await renderAt(isMobile, beforePage);
                    await renderAt(isMobile, emptyPage);
                    expect(fieldNames(), `round ${round}`).toEqual([]);
                    await renderAt(isMobile, afterPage);
                    const expectFieldKept = editField('first');

                    for (const crossed of [!isMobile, isMobile, !isMobile, isMobile]) {
                        await renderAt(crossed, afterPage);
                        expect(fieldNames()).toEqual(['first', 'in-fragment', 'last']);
                        expectFieldKept();
                    }
                }
            },
        );

        it.each([true, false])(
            'keeps a field when an extension replaces the full-width list with a main block (mobile: %s)',
            async isMobile => {
                registerExtension('main', { blockId: 'list-table', order: 'replace' });
                const page = (
                    <PageLayout>
                        <FullWidthPageBlock blockId="list-table">
                            <input name="list" />
                        </FullWidthPageBlock>
                    </PageLayout>
                );
                await renderAt(isMobile, page);
                expect(fieldNames()).toEqual(['list']);
                showExtension = true;
                await renderAt(isMobile, page);
                expect(fieldNames()).toEqual(['extension']);
                const expectFieldKept = editField('extension');

                for (const crossed of [!isMobile, isMobile, !isMobile]) {
                    await renderAt(crossed, page);
                    expectFieldKept();
                }
            },
        );

        describe('when extensions swap a main replacement and a full-width replacement', () => {
            let shown: 'main' | 'full';

            beforeEach(() => {
                shown = 'main';
                for (const column of ['main', 'full'] as const) {
                    registerDashboardPageBlock({
                        id: `replace-${column}`,
                        location: {
                            pageId: 'role-detail',
                            column,
                            position: { blockId: 'list-table', order: 'replace' },
                        },
                        component: () => <input name={`replace-${column}`} />,
                        shouldRender: () => shown === column,
                    });
                }
            });

            const page = (
                <PageLayout>
                    <FullWidthPageBlock blockId="list-table">
                        <input name="list" />
                    </FullWidthPageBlock>
                </PageLayout>
            );
            // The element that holds the blocks inside the element of the layout
            const columnElements = () => Array.from(host.querySelectorAll(':scope > div > div > div'));

            it.each([
                { from: 'main', to: 'full' },
                { from: 'full', to: 'main' },
            ] as const)(
                'does not keep the mobile element of the $from block after the $to block on desktop',
                async ({ from, to }) => {
                    shown = from;
                    await renderAt(true, page);
                    const [mobileElement] = columnElements();
                    editField(`replace-${from}`);

                    shown = to;
                    await renderAt(false, page);
                    expect(fieldNames()).toEqual([`replace-${to}`]);
                    // Kept, it would be the empty main column after the new block, and the Tab key
                    // would leave the page.
                    expect(mobileElement.isConnected).toBe(false);
                    expect(host.querySelector<HTMLInputElement>('input')?.value).toBe('');
                },
            );

            it.each([
                { from: 'main', to: 'full' },
                { from: 'full', to: 'main' },
            ] as const)(
                'keeps a field when the $from block becomes the $to block on mobile before the resize',
                async ({ from, to }) => {
                    shown = from;
                    await renderAt(true, page);
                    shown = to;
                    await renderAt(true, page);
                    const expectFieldKept = editField(`replace-${to}`);

                    for (const isMobile of [false, true, false]) {
                        await renderAt(isMobile, page);
                        expectFieldKept();
                    }
                },
            );

            it.each([
                { from: 'main', to: 'full' },
                { from: 'full', to: 'main' },
            ] as const)(
                'keeps a field when the $from block becomes the $to block on desktop before the resize',
                async ({ from, to }) => {
                    shown = from;
                    await renderAt(false, page);
                    shown = to;
                    await renderAt(false, page);
                    const expectFieldKept = editField(`replace-${to}`);

                    for (const isMobile of [true, false, true]) {
                        await renderAt(isMobile, page);
                        expectFieldKept();
                    }
                },
            );
        });

        // This component keeps state outside PageBlock.
        const StatefulBlock = ({
            column,
            blockId,
            name = blockId,
        }: {
            column: 'main' | 'full';
            blockId?: string;
            name?: string;
        }) => {
            const [owner] = React.useState(name);
            return (
                <PageBlock column={column} blockId={blockId}>
                    <input name={name} data-owner={owner} />
                </PageBlock>
            );
        };

        // These blocks have no key, as in the app, so React matches them by position.
        const unkeyedBlocks = {
            PageBlock: (id: string) => (
                <PageBlock column="main" blockId={id}>
                    <input name={id} />
                </PageBlock>
            ),
            'full-width PageBlock': (id: string) => (
                <PageBlock column="full" blockId={id}>
                    <input name={id} />
                </PageBlock>
            ),
            FullWidthPageBlock: (id: string) => (
                <FullWidthPageBlock blockId={id}>
                    <input name={id} />
                </FullWidthPageBlock>
            ),
            'component with its own state': (id: string) => <StatefulBlock column="main" blockId={id} />,
        };

        it.each(
            (Object.keys(unkeyedBlocks) as Array<keyof typeof unkeyedBlocks>).flatMap(type =>
                [true, false].flatMap(isMobile =>
                    [true, false].map(crosses => ({ type, isMobile, crosses })),
                ),
            ),
        )(
            'does not give the unsaved text of a $type to the block that replaces it (mobile: $isMobile, crosses: $crosses)',
            async ({ type, isMobile, crosses }) => {
                const page = (id: string) => <PageLayout>{unkeyedBlocks[type](id)}</PageLayout>;
                await renderAt(isMobile, page('first'));
                const expectFieldKept = editField('first');
                await renderAt(isMobile, page('first'));
                expectFieldKept();

                await renderAt(crosses ? !isMobile : isMobile, page('second'));
                expect(fieldNames()).toEqual(['second']);
                expect(host.querySelector<HTMLInputElement>('input')?.value).toBe('');
                expect(host.querySelector('input')?.dataset.owner).toBe(
                    type === 'component with its own state' ? 'second' : undefined,
                );
                expect(document.activeElement).toBe(document.body);
            },
        );

        // Restored also when the test fails.
        function spyOnErrors() {
            const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            onTestFinished(() => errors.mockRestore());
            return errors;
        }

        it.each([true, false])('keeps blocks that have the same ID (mobile: %s)', async isMobile => {
            const errors = spyOnErrors();
            const page = (
                <PageLayout>
                    <PageBlock column="main" blockId="same">
                        <input name="first" />
                    </PageBlock>
                    <PageBlock column="main" blockId="same">
                        <input name="last" />
                    </PageBlock>
                </PageLayout>
            );
            await renderAt(isMobile, page);
            const expectFieldKept = editField('last');
            await renderAt(!isMobile, page);
            expect(fieldNames()).toEqual(['first', 'last']);
            expectFieldKept();
            expect(errors).not.toHaveBeenCalled();
        });

        it.each([true, false])(
            'keeps a block that has a key when another block comes before it (mobile: %s)',
            async isMobile => {
                const page = (visible: boolean) => (
                    <PageLayout>
                        {visible && block('conditional')}
                        <PageBlock key="own-key" column="main" blockId="keyed">
                            <input name="keyed" />
                        </PageBlock>
                    </PageLayout>
                );
                await renderAt(isMobile, page(false));
                const expectFieldKept = editField('keyed');
                await renderAt(isMobile, page(true));
                expect(fieldNames()).toEqual(['conditional', 'keyed']);
                expectFieldKept();
            },
        );

        it.each([true, false])(
            'keeps a block whose own key looks like the key made from another block ID (mobile: %s)',
            async isMobile => {
                const errors = spyOnErrors();
                // Without a prefix, React.Children.map makes the key `.$a/.0` for both blocks.
                const page = (visible: boolean) => (
                    <PageLayout>
                        {visible && block('.$a')}
                        <PageBlock key="a/.0" column="main" blockId="keyed">
                            <input name="keyed" />
                        </PageBlock>
                    </PageLayout>
                );
                await renderAt(isMobile, page(true));
                expect(fieldNames()).toEqual(['.$a', 'keyed']);
                const expectFieldKept = editField('keyed');

                for (const visible of [false, true]) {
                    await renderAt(isMobile, page(visible));
                    expect(fieldNames()).toEqual(visible ? ['.$a', 'keyed'] : ['keyed']);
                    expectFieldKept();
                }
                await renderAt(!isMobile, page(true));
                expectFieldKept();
                expect(errors).not.toHaveBeenCalled();
            },
        );

        it.each(
            [undefined, 'same'].flatMap(blockId =>
                [true, false].flatMap(isMobile =>
                    [true, false].map(crosses => ({ blockId, isMobile, crosses })),
                ),
            ),
        )(
            'resets a block with the ID $blockId when its key changes (mobile: $isMobile, crosses: $crosses)',
            async ({ blockId, isMobile, crosses }) => {
                const page = (name: string) => (
                    <PageLayout>
                        <StatefulBlock key={name} column="main" blockId={blockId} name={name} />
                    </PageLayout>
                );
                await renderAt(isMobile, page('first'));
                editField('first');
                await renderAt(crosses ? !isMobile : isMobile, page('second'));
                expect(fieldNames()).toEqual(['second']);
                const field = host.querySelector<HTMLInputElement>('input');
                expect(field?.value).toBe('');
                expect(field?.dataset.owner).toBe('second');
            },
        );

        it.each(
            [undefined, 'same'].flatMap(blockId => [true, false].map(isMobile => ({ blockId, isMobile }))),
        )(
            'resets a block with the ID $blockId when another component replaces it (mobile: $isMobile)',
            async ({ blockId, isMobile }) => {
                const OtherBlock = (props: React.ComponentProps<typeof StatefulBlock>) => (
                    <StatefulBlock {...props} />
                );
                const page = (other: boolean) => (
                    <PageLayout>
                        {other ? (
                            <OtherBlock column="main" blockId={blockId} name="second" />
                        ) : (
                            <StatefulBlock column="main" blockId={blockId} name="first" />
                        )}
                    </PageLayout>
                );
                await renderAt(isMobile, page(false));
                editField('first');
                await renderAt(!isMobile, page(true));
                expect(fieldNames()).toEqual(['second']);
                const field = host.querySelector<HTMLInputElement>('input');
                expect(field?.value).toBe('');
                expect(field?.dataset.owner).toBe('second');
            },
        );

        it.each([true, false])('keeps a block that has no ID (mobile: %s)', async isMobile => {
            const page = () => (
                <PageLayout>
                    <StatefulBlock column="main" name="first" />
                    <StatefulBlock column="main" name="last" />
                </PageLayout>
            );
            await renderAt(isMobile, page());
            const expectFieldKept = editField('last');

            for (const crossed of [isMobile, !isMobile, isMobile]) {
                await renderAt(crossed, page());
                expect(fieldNames()).toEqual(['first', 'last']);
                expectFieldKept();
            }
        });

        it.each([true, false])(
            'keeps the custom fields block, which has no ID (mobile: %s)',
            async isMobile => {
                const serverConfig = {
                    entityCustomFields: [
                        {
                            entityName: 'Role',
                            customFields: [{ name: 'note', type: 'string', list: false, nullable: true }],
                        },
                    ],
                } as unknown as ServerConfig;
                const page = (
                    <ServerConfigContext.Provider value={serverConfig}>
                        <PageLayout>
                            {block('first')}
                            <CustomFieldsPageBlock column="main" entityType="Role" control={{} as any} />
                            {block('last')}
                        </PageLayout>
                    </ServerConfigContext.Provider>
                );
                await renderAt(isMobile, page);
                expect(fieldNames()).toEqual(['first', 'custom-Role', 'last']);
                const expectFieldKept = editField('custom-Role');

                for (const crossed of [!isMobile, isMobile]) {
                    await renderAt(crossed, page);
                    expectFieldKept();
                }
            },
        );

        it('does not give the state of a component to another block when a mixed page crosses the breakpoint', async () => {
            const page = (showMain: boolean) => (
                <PageLayout>
                    {showMain && <StatefulBlock column="main" blockId="main" />}
                    <StatefulBlock column="full" blockId="full" />
                </PageLayout>
            );
            await renderAt(true, page(false));
            await renderAt(true, page(true));
            await renderAt(false, page(true));
            expect(fieldNames()).toEqual(['full', 'main']);
            expect(host.querySelector<HTMLInputElement>('input[name="full"]')?.dataset.owner).toBe('full');
        });

        it('keeps a side field on mobile when a main block comes and goes after it', async () => {
            const page = (visible: boolean) => (
                <PageLayout>
                    {block('first')}
                    {block('side', 'side')}
                    {visible && block('conditional')}
                    {block('last-side', 'side')}
                </PageLayout>
            );
            await renderAt(true, page(false));
            const expectFieldKept = editField('side');

            for (const visible of [true, false, true]) {
                await renderAt(true, page(visible));
                expectFieldKept();
            }
        });

        it('keeps a full-width field on desktop when the first main block comes and goes', async () => {
            const page = (visible: boolean) => (
                <PageLayout>
                    {visible && block('conditional')}
                    {block('full', 'full')}
                </PageLayout>
            );
            await renderAt(false, page(false));
            const expectFieldKept = editField('full');

            for (const visible of [true, false, true]) {
                await renderAt(false, page(visible));
                expectFieldKept();
            }
        });

        it('keeps the block order of a page with mixed columns at every width', async () => {
            registerExtension('main', { blockId: 'first', order: 'before' });
            showExtension = true;
            const page = (
                <PageLayout>
                    {block('first')}
                    {block('side', 'side')}
                    {block('full', 'full')}
                    {block('last')}
                </PageLayout>
            );
            for (const isMobile of [true, false, true, false]) {
                await renderAt(isMobile, page);
                expect(fieldNames()).toEqual(
                    isMobile
                        ? ['extension', 'first', 'side', 'full', 'last']
                        : ['full', 'extension', 'first', 'last', 'side'],
                );
            }
        });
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

    // OSS-2005 — the Store a page shows stays readable and pickable on a narrow screen
    it.each([
        { isDesktop: true, ids: ['extension', 'secondary', 'store-picker', 'save-button'] },
        { isDesktop: false, ids: ['store-picker', 'extension', 'save-button'] },
    ])('shows an item with showOnMobile at every width (desktop: $isDesktop)', ({ isDesktop, ids }) => {
        registerActionBarItem('extension');

        const markup = renderActionBar(
            [
                <ActionBarItem key="secondary" itemId="secondary">
                    <button type="button" data-testid="action-bar-secondary" />
                </ActionBarItem>,
                <ActionBarItem key="store" itemId="store-picker" showOnMobile>
                    <button type="button" data-testid="action-bar-store-picker" />
                </ActionBarItem>,
                <ActionBarItem key="save" itemId="save-button">
                    <button type="button" data-testid="action-bar-save-button" />
                </ActionBarItem>,
            ],
            { isDesktop },
        );

        expect(getRenderedActionBarIds(markup)).toEqual(ids);
    });

    it('does not take an item with showOnMobile for the primary action', () => {
        const markup = renderActionBar(
            [
                <ActionBarItem key="save" itemId="save-button">
                    <button type="button" data-testid="action-bar-save-button" />
                </ActionBarItem>,
                <ActionBarItem key="store" itemId="store-picker" showOnMobile>
                    <button type="button" data-testid="action-bar-store-picker" />
                </ActionBarItem>,
            ],
            { isDesktop: false },
        );

        expect(getRenderedActionBarIds(markup)).toEqual(['store-picker', 'save-button']);
    });

    describe('extension items at an item with showOnMobile', () => {
        const storePicker = (
            <ActionBarItem key="store" itemId="store-picker" showOnMobile>
                <button type="button" data-testid="action-bar-store-picker" />
            </ActionBarItem>
        );
        const saveButton = (
            <ActionBarItem key="save" itemId="save-button">
                <button type="button" data-testid="action-bar-save-button" />
            </ActionBarItem>
        );
        const renderOnMobile = (children: React.ReactNode) =>
            getRenderedActionBarIds(renderActionBar(children, { isDesktop: false }));

        it.each([
            { order: 'before' as const, ids: ['placed', 'store-picker', 'other', 'save-button'] },
            { order: 'after' as const, ids: ['store-picker', 'placed', 'other', 'save-button'] },
            { order: 'replace' as const, ids: ['placed', 'other', 'save-button'] },
        ])('keeps an item placed "$order" beside it on mobile', ({ order, ids }) => {
            registerActionBarItem('other');
            registerActionBarItem('placed', { itemId: 'store-picker', order });

            expect(renderOnMobile([storePicker, saveButton])).toEqual(ids);
        });

        it('keeps an item placed at another extension item beside it on mobile', () => {
            registerActionBarItem('other');
            registerActionBarItem('placed', { itemId: 'store-picker', order: 'replace' });
            registerActionBarItem('second', { itemId: 'placed', order: 'after' });

            expect(renderOnMobile([storePicker, saveButton])).toEqual([
                'placed',
                'second',
                'other',
                'save-button',
            ]);
        });

        it('shows the only item of a page when that is a Store picker', () => {
            expect(renderOnMobile([storePicker])).toEqual(['store-picker']);
        });

        it.each([true, false])(
            'does not demote an item that replaces the only action beside a Store picker (desktop: %s)',
            isDesktop => {
                registerActionBarItem('replacement', { itemId: 'save-button', order: 'replace' });

                const markup = renderActionBar([storePicker, saveButton], { isDesktop });

                expect(getRenderedActionBarIds(markup)).toEqual(['store-picker', 'replacement']);
                expect(markup).not.toContain('[--primary:var(--secondary)]');
            },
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

describe('The language select of a block with translated fields', () => {
    let host: HTMLElement;
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        globalRegistry.get('dashboardPageBlockRegistry').clear();
        // The fallback text of a translated field uses the instance which the app activates
        globalI18n.loadAndActivate({ locale: 'en', messages: {} });
        contentLanguagesMock.contentLanguage = 'de';
        contentLanguagesMock.languages = [
            { code: 'de', label: 'German' },
            { code: 'en', label: 'English' },
        ];
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        host.remove();
        globalRegistry.get('dashboardPageBlockRegistry').clear();
    });

    function TranslatedForm({ children }: { children: React.ReactNode }) {
        const form = useForm({
            defaultValues: {
                translations: [
                    { languageCode: 'en', name: 'Hat' },
                    { languageCode: 'de', name: 'Hut' },
                ],
            },
        });
        return <FormProvider {...form}>{children}</FormProvider>;
    }

    function NameField() {
        return (
            <TranslatableFormFieldWrapper
                name="name"
                label="Name"
                render={({ field }) => <input data-testid="name-input" {...field} />}
            />
        );
    }

    const render = (page: React.ReactNode) =>
        act(async () => {
            const contextValue = {
                settings: { devMode: false, displayUiExtensionPoints: false },
            } as unknown as UserSettingsContextType;
            root.render(
                <I18nProvider i18n={i18n}>
                    <UserSettingsContext.Provider value={contextValue}>
                        <PageContext.Provider value={{ pageId: 'product-detail' }}>
                            <TranslatedForm>{page}</TranslatedForm>
                        </PageContext.Provider>
                    </UserSettingsContext.Provider>
                </I18nProvider>,
            );
        });

    it("shows the select on an extension's own block which holds a translated field, and edits the page's language", async () => {
        await render(
            <PageLayout>
                <PageBlock column="main" blockId="my-extension-block">
                    <div data-page-block-id="my-extension-block">
                        <NameField />
                    </div>
                </PageBlock>
                <PageBlock column="main" blockId="plain">
                    <div data-page-block-id="plain">
                        <input name="plain" />
                    </div>
                </PageBlock>
            </PageLayout>,
        );
        expect(host.querySelectorAll('[data-testid="page-language-select"]')).toHaveLength(1);
        expect(host.querySelector<HTMLInputElement>('[data-testid="name-input"]')?.value).toBe('Hut');
    });

    it('shows the select on a registered extension block which holds a translated field', async () => {
        registerDashboardPageBlock({
            id: 'translated-extension',
            title: 'Translated extension',
            location: {
                pageId: 'product-detail',
                column: 'main',
                position: { blockId: 'main-form', order: 'after' },
            },
            component: () => <NameField />,
        });
        await render(
            <PageLayout>
                <PageBlock column="main" blockId="main-form">
                    <input name="main" />
                </PageBlock>
            </PageLayout>,
        );
        expect(host.querySelectorAll('[data-testid="page-language-select"]')).toHaveLength(1);
        expect(host.textContent).toContain('Translated extension');
    });

    it('shows one select on every block with translated fields, all with the same language', async () => {
        await render(
            <PageLayout>
                <PageBlock column="main" blockId="first">
                    <NameField />
                </PageBlock>
                <PageBlock column="side" blockId="second">
                    <NameField />
                </PageBlock>
            </PageLayout>,
        );
        expect(host.querySelectorAll('[data-testid="page-language-select"]')).toHaveLength(2);
        expect(selectedLanguages()).toEqual(['German', 'German']);
    });

    it("switches the fields of every block when one block's select picks another language", async () => {
        // The test DOM has no CSS.escape, which the open Select uses
        vi.stubGlobal('CSS', { escape: (value: string) => value });
        await render(
            <PageLayout>
                <PageBlock column="main" blockId="first">
                    <NameField />
                </PageBlock>
                <PageBlock column="side" blockId="second">
                    <NameField />
                </PageBlock>
            </PageLayout>,
        );
        expect(nameValues()).toEqual(['Hut', 'Hut']);

        const secondSelect = host.querySelectorAll<HTMLElement>('[data-testid="page-language-select"]')[1];
        await act(async () => secondSelect.click());
        const english = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
            option => option.textContent === 'English',
        );
        expect(english).toBeDefined();
        // A Select takes an option only after the pointer went down on it
        await act(async () => {
            english!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
            english!.click();
        });

        expect(selectedLanguages()).toEqual(['English', 'English']);
        expect(nameValues()).toEqual(['Hat', 'Hat']);
        vi.unstubAllGlobals();
    });

    /** The language each block's select shows, from its SelectValue. */
    const selectedLanguages = () =>
        [...host.querySelectorAll('[data-testid="page-language-select"]')].map(
            select => select.querySelector('[data-slot="select-value"]')?.textContent,
        );

    const nameValues = () =>
        [...host.querySelectorAll<HTMLInputElement>('[data-testid="name-input"]')].map(input => input.value);

    it('keeps the place of the select in the skeleton of a page with translated fields', async () => {
        const skeletonHeaders = async (translated: boolean) => {
            await render(
                <DetailPageSkeletonBlocks
                    layout={{ blocks: [{ column: 'main', blockId: 'main-form', translated }] }}
                />,
            );
            expect(host.querySelector('[data-testid="page-language-select"]')).toBeNull();
            return host.querySelectorAll('[data-slot="card-header"] [data-slot="skeleton"]').length;
        };
        expect(await skeletonHeaders(true)).toBe(1);
        expect(await skeletonHeaders(false)).toBe(0);

        contentLanguagesMock.languages = [{ code: 'de', label: 'German' }];
        expect(await skeletonHeaders(true)).toBe(0);
    });

    it('keeps the place of the select in the skeleton of custom fields, for a translated field on any tab', async () => {
        const skeletonHeaders = async (type: string, tab?: string) => {
            const field = { list: false, nullable: true };
            const customFields = [
                { ...field, name: 'note', type: 'string' },
                { ...field, name: 'title', type, ui: { tab } },
            ];
            const serverConfig = {
                entityCustomFields: [{ entityName: 'Role', customFields }],
            } as unknown as ServerConfig;
            await render(
                <ServerConfigContext.Provider value={serverConfig}>
                    <DetailPageSkeletonBlocks
                        layout={{
                            blocks: [
                                {
                                    column: 'main',
                                    blockId: 'custom-fields',
                                    content: 'custom-fields',
                                    entityType: 'Role',
                                },
                            ],
                        }}
                    />
                </ServerConfigContext.Provider>,
            );
            expect(host.querySelectorAll('[data-slot="card"]')).toHaveLength(1);
            return host.querySelectorAll('[data-slot="card-header"] [data-slot="skeleton"]').length;
        };
        expect(await skeletonHeaders('localeString')).toBe(1);
        expect(await skeletonHeaders('localeText', 'SEO')).toBe(1);
        expect(await skeletonHeaders('string')).toBe(0);
    });

    it('shows no select, and no empty header, when the page has one language', async () => {
        contentLanguagesMock.languages = [{ code: 'de', label: 'German' }];
        await render(
            <PageLayout>
                <PageBlock column="main" blockId="only">
                    <NameField />
                </PageBlock>
            </PageLayout>,
        );
        expect(host.querySelector('[data-testid="page-language-select"]')).toBeNull();
        expect(host.querySelector('[data-slot="card-header"]')).toBeNull();
    });
});
