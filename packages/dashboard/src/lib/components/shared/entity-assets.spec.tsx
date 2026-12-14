import { AssetFragment } from '@/vdb/graphql/fragments.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { EntityAssets } from './entity-assets.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

function renderAssets(onChange: () => void, assets: AssetFragment[] = []) {
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <EntityAssets assets={assets} featuredAsset={assets[0]} onChange={onChange} />
            </I18nProvider>,
        ),
    );
}

const addAssetButton = () =>
    Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Add asset');

const asset = {
    id: '1',
    name: 'chair.jpg',
    preview: 'http://localhost/assets/preview/chair.jpg',
    source: 'http://localhost/assets/source/chair.jpg',
    width: 800,
    height: 600,
    focalPoint: null,
} as AssetFragment;

afterEach(() => act(() => root.render(null)));

describe('EntityAssets', () => {
    // The asset picker returns focus to the element that opened it. A remounted button is a new
    // element, so focus would drop to the page when the picker closes (OSS-1397).
    it('keeps the same Add asset button across renders', () => {
        renderAssets(() => undefined);
        const before = addAssetButton();
        expect(before).toBeDefined();

        renderAssets(() => undefined);

        expect(addAssetButton()).toBe(before);
    });

    // OSS-1612 — with no assets the add tile fills the featured slot. When the first asset is
    // added, the same button becomes the small tile after the thumbnails, so focus can return to it.
    it('keeps the Add asset button when the first asset is added', () => {
        renderAssets(() => undefined);
        const empty = addAssetButton();
        expect(empty?.className).toContain('size-34');

        renderAssets(() => undefined, [asset]);

        expect(addAssetButton()).toBe(empty);
        expect(empty?.className).toContain('size-16');
    });
});
