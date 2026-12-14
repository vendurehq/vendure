import { AssetFragment } from '@/vdb/graphql/fragments.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EntityAssets } from './entity-assets.js';

// The real dialog loads the asset over the API. These tests only need to know that it opens.
vi.mock('./asset/asset-preview-dialog.js', () => ({
    AssetPreviewDialog: ({ asset }: { asset: { name: string } }) => (
        <div data-testid="preview-dialog">{asset.name}</div>
    ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

function renderAssets(
    onChange: () => void,
    assets: AssetFragment[] = [],
    props: Pick<ComponentProps<typeof EntityAssets>, 'compact' | 'updatePermissions'> = {},
) {
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <EntityAssets assets={assets} featuredAsset={assets[0]} onChange={onChange} {...props} />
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
const secondAsset = { ...asset, id: '2', name: 'table.jpg' };

const byLabel = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const pressKey = (element: Element, code: string) =>
    act(async () => {
        element.dispatchEvent(
            new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true }),
        );
        // The keyboard sensor adds its own key listener in a timeout.
        await new Promise(resolve => setTimeout(resolve));
    });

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

    // OSS-1775 — the featured image opened the preview on click only, so the keyboard skipped it.
    it.each([
        { compact: false, updatePermissions: true },
        { compact: false, updatePermissions: false },
        { compact: true, updatePermissions: true },
        { compact: true, updatePermissions: false },
    ])('opens the preview from a named button on the featured image: %o', props => {
        renderAssets(() => undefined, [asset], props);
        const preview = byLabel('Preview of chair.jpg');

        expect(preview?.tagName).toBe('BUTTON');
        expect(preview?.getAttribute('type')).toBe('button');
        expect(preview?.tabIndex).toBe(0);
        expect(preview?.querySelector('img')).not.toBeNull();
        expect(preview?.querySelector('button, [role="button"]')).toBeNull();

        act(() => preview?.click());

        expect(container.querySelector('[data-testid="preview-dialog"]')?.textContent).toBe('chair.jpg');
    });

    // OSS-1775 — the keys went to a parent of the element that listens for them.
    it('picks up a thumbnail with the keyboard from its Reorder control', async () => {
        const onChange = vi.fn();
        renderAssets(onChange, [asset, secondAsset]);
        const reorder = byLabel('Reorder chair.jpg');
        expect(reorder).not.toBeNull();

        await pressKey(reorder!, 'Space');
        expect(reorder?.getAttribute('aria-pressed')).toBe('true');

        await pressKey(reorder!, 'Escape');
        expect(reorder?.getAttribute('aria-pressed')).not.toBe('true');
        expect(onChange).not.toHaveBeenCalled();
    });

    // OSS-1775 — a button inside a role="button" element is hidden from assistive technology.
    it('keeps the Actions button outside the Reorder control', () => {
        renderAssets(() => undefined, [asset]);
        const actions = byLabel('Actions for chair.jpg');

        expect(actions).not.toBeNull();
        expect(actions?.closest('[role="button"]')).toBeNull();
    });

    it('marks the Reorder control as disabled and shows no Actions button without update permission', async () => {
        renderAssets(() => undefined, [asset, secondAsset], { updatePermissions: false });
        const reorder = byLabel('Reorder chair.jpg');

        expect(reorder?.getAttribute('aria-disabled')).toBe('true');
        expect(byLabel('Actions for chair.jpg')).toBeNull();

        await pressKey(reorder!, 'Space');
        expect(reorder?.getAttribute('aria-pressed')).not.toBe('true');
    });
});
