import { registerDashboardPageBlock } from '@/vdb/framework/layout-engine/layout-extensions.js';
import { PageBlock, PageLayout } from '@/vdb/framework/layout-engine/page-layout.js';
import { PageContext } from '@/vdb/framework/layout-engine/page-provider.js';
import { globalRegistry } from '@/vdb/framework/registry/global-registry.js';
import { UserSettingsContext, type UserSettingsContextType } from '@/vdb/providers/user-settings.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AssetsBlockAnchor, MainFormAssets } from './main-form-assets.js';

const hasPermissionsMock = vi.hoisted(() => vi.fn((_perms: string[]) => true));

vi.mock('@/vdb/hooks/use-platform-promotion.js', async () => {
    const { createPlatformPromotionState } = await import(
        '@/vdb/framework/platform-promotion/platform-promotion.fixture.js'
    );
    return { usePlatformPromotion: () => createPlatformPromotionState([], true) };
});
vi.mock('@/vdb/hooks/use-mobile.js', () => ({ useIsMobile: () => false }));
vi.mock('@/vdb/hooks/use-permissions.js', () => ({
    usePermissions: () => ({ hasPermissions: hasPermissionsMock }),
}));

const pageId = 'product-detail';
const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const userSettings = {
    settings: { devMode: false, displayUiExtensionPoints: false },
} as unknown as UserSettingsContextType;

function registerAssetsBlock(
    id: string,
    order: 'before' | 'after' | 'replace',
    options: { requiresPermission?: string[]; shouldRender?: () => boolean } = {},
) {
    registerDashboardPageBlock({
        id,
        title: id,
        location: { pageId, column: 'side', position: { blockId: 'assets', order } },
        component: () => <div data-testid={`block-${id}`} />,
        ...options,
    });
}

/** The page's blocks as on the Product page: assets in the main-form card, the anchor last in the side column. */
function renderPage() {
    const markup = renderToStaticMarkup(
        <UserSettingsContext.Provider value={userSettings}>
            <I18nProvider i18n={i18n}>
                <PageContext.Provider value={{ pageId }}>
                    <PageLayout>
                        <PageBlock column="main" blockId="main-form">
                            <MainFormAssets>
                                <div data-testid="block-built-in-assets" />
                            </MainFormAssets>
                        </PageBlock>
                        <PageBlock column="side" blockId="facet-values">
                            <div data-testid="block-facet-values" />
                        </PageBlock>
                        <AssetsBlockAnchor column="side" blockId="assets" />
                    </PageLayout>
                </PageContext.Provider>
            </I18nProvider>
        </UserSettingsContext.Provider>,
    );
    return Array.from(markup.matchAll(/data-testid="block-([^"]+)"/g)).map(match => match[1]);
}

describe('assets in the main-form card', () => {
    beforeEach(() => {
        hasPermissionsMock.mockReset();
        hasPermissionsMock.mockReturnValue(true);
        globalRegistry.get('dashboardPageBlockRegistry').clear();
    });

    it('renders the built-in assets and no empty card for the anchor', () => {
        expect(renderPage()).toEqual(['built-in-assets', 'facet-values']);
    });

    it('places extension blocks before and after `assets` at the end of the side column', () => {
        registerAssetsBlock('before', 'before');
        registerAssetsBlock('after', 'after');

        expect(renderPage()).toEqual(['built-in-assets', 'facet-values', 'before', 'after']);
    });

    it('hides the built-in assets when an extension block replaces `assets`', () => {
        registerAssetsBlock('replacement', 'replace');

        expect(renderPage()).toEqual(['facet-values', 'replacement']);
    });

    it('keeps the built-in assets when the replacing block is denied by permissions', () => {
        hasPermissionsMock.mockReturnValue(false);
        registerAssetsBlock('replacement', 'replace', { requiresPermission: ['ReadSecret'] });

        expect(renderPage()).toEqual(['built-in-assets', 'facet-values']);
    });

    it('keeps the built-in assets when the replacing block does not render', () => {
        registerAssetsBlock('replacement', 'replace', { shouldRender: () => false });

        expect(renderPage()).toEqual(['built-in-assets', 'facet-values']);
    });
});
