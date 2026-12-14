import { AssetFragment } from '@/vdb/graphql/fragments.js';
import type { DndContextProps, DragEndEvent } from '@dnd-kit/core';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act, type ComponentProps, StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EntityAssets } from './entity-assets.js';

// The real dialog loads the asset over the API. These tests only need to know that it opens.
vi.mock('./asset/asset-preview-dialog.js', () => ({
    AssetPreviewDialog: ({ asset }: { asset: { name: string } }) => (
        <div data-testid="preview-dialog">{asset.name}</div>
    ),
}));

// The real context, which also keeps its drop handler for the drops that no key or pointer can make.
let dropHandler: DndContextProps['onDragEnd'];
vi.mock('@dnd-kit/core', async importOriginal => {
    const original = await importOriginal<typeof import('@dnd-kit/core')>();
    return {
        ...original,
        DndContext: (props: DndContextProps) => {
            dropHandler = props.onDragEnd;
            return <original.DndContext {...props} />;
        },
    };
});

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

// jsdom has no layout. Put the thumbnails in a row, 72px apart.
const layOutThumbnailsInRow = () =>
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const tile = this.matches('.group') ? this : this.parentElement;
        const index = tile?.matches('.group') ? Array.from(tile.parentElement!.children).indexOf(tile) : 0;
        return new DOMRect(index * 72, 0, 64, 64);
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

    // OSS-1775 — the drop called onChange inside a state updater. React runs an updater while it
    // renders, and twice in strict mode, so the form logged an error and changed twice.
    describe('drop', () => {
        const assets = [asset, secondAsset, { ...asset, id: '3', name: 'lamp.jpg' }];
        const onChange = vi.fn();
        const names = () =>
            Array.from(container.querySelectorAll('[aria-label^="Reorder "]')).map(element =>
                element.getAttribute('aria-label')?.replace('Reorder ', ''),
            );

        // A parent that renders on each change, as the form on the detail page does
        function Parent() {
            const [changes, setChanges] = useState(0);
            return (
                <div data-changes={changes}>
                    <EntityAssets
                        assets={assets}
                        featuredAsset={secondAsset}
                        onChange={value => {
                            onChange(value);
                            setChanges(count => count + 1);
                        }}
                    />
                </div>
            );
        }
        beforeEach(() => {
            onChange.mockClear();
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            layOutThumbnailsInRow();
            act(() =>
                root.render(
                    <StrictMode>
                        <I18nProvider i18n={i18n}>
                            <Parent />
                        </I18nProvider>
                    </StrictMode>,
                ),
            );
        });

        afterEach(() => vi.restoreAllMocks());

        const dropWithKeyboard = async () => {
            const reorder = byLabel('Reorder chair.jpg')!;
            await pressKey(reorder, 'Space');
            await pressKey(reorder, 'ArrowRight');
            await pressKey(reorder, 'Space');
        };
        const pointer = (target: EventTarget, type: string, clientX: number) =>
            act(async () => {
                // jsdom in Vitest has no PointerEvent
                const event = new MouseEvent(type, { clientX, clientY: 32, button: 0, bubbles: true });
                target.dispatchEvent(Object.assign(event, { isPrimary: true }));
                await new Promise(resolve => setTimeout(resolve));
            });
        const dropWithPointer = async () => {
            await pointer(byLabel('Reorder chair.jpg')!, 'pointerdown', 32);
            await pointer(document, 'pointermove', 40);
            await pointer(document, 'pointermove', 104);
            await pointer(document, 'pointerup', 104);
        };

        it.each([
            ['keyboard', dropWithKeyboard],
            ['pointer', dropWithPointer],
        ])('emits the new order once after a %s drop, with no React error', async (_, drop) => {
            await drop();

            expect(names()).toEqual(['table.jpg', 'chair.jpg', 'lamp.jpg']);
            expect(console.error).not.toHaveBeenCalled();
            expect(onChange.mock.calls).toEqual([[{ assetIds: ['2', '1', '3'], featuredAssetId: '2' }]]);
        });

        it('starts a second drop from the order of the first one', async () => {
            await dropWithKeyboard();
            await dropWithKeyboard();

            expect(names()).toEqual(['table.jpg', 'lamp.jpg', 'chair.jpg']);
            expect(onChange.mock.calls.map(([value]) => value.assetIds)).toEqual([
                ['2', '1', '3'],
                ['2', '3', '1'],
            ]);
        });

        it.each([
            ['on its own place', '1', '1'],
            ['outside the list', '1', undefined],
            ['of an unknown asset', 'unknown', '1'],
            ['on an unknown asset', '1', 'unknown'],
        ])('ignores a drop %s', (_, activeId, overId) => {
            act(() =>
                dropHandler?.({
                    active: { id: activeId },
                    over: overId ? { id: overId } : null,
                } as DragEndEvent),
            );

            expect(names()).toEqual(['chair.jpg', 'table.jpg', 'lamp.jpg']);
            expect(onChange).not.toHaveBeenCalled();
        });
    });

    // OSS-1775 — a button inside a role="button" element is hidden from assistive technology.
    it('keeps the Actions button outside the Reorder control', () => {
        renderAssets(() => undefined, [asset]);
        const actions = byLabel('Actions for chair.jpg');

        expect(actions).not.toBeNull();
        expect(actions?.closest('[role="button"]')).toBeNull();
    });

    // OSS-1921 — the thumbnails kept the role, tab stop, label and cursor of a drag that cannot start.
    describe.each([{ compact: false }, { compact: true }])('without update permission: %o', ({ compact }) => {
        const readOnly = { compact, updatePermissions: false };
        const editable = { compact, updatePermissions: true };
        const featured = () => byLabel('Preview of chair.jpg')!;
        const thumbnails = () =>
            Array.from(container.querySelectorAll('img')).filter(image => !featured().contains(image));
        const tabStops = () =>
            Array.from(container.querySelectorAll<HTMLElement>('button, [tabindex]'))
                .filter(element => element.tabIndex >= 0)
                .map(element => element.getAttribute('aria-label') ?? element.textContent);

        afterEach(() => vi.restoreAllMocks());

        it.each([
            ['one asset', [asset]],
            ['several assets', [asset, secondAsset]],
        ])('shows the thumbnails of %s as plain images', (_, assets) => {
            renderAssets(() => undefined, assets, readOnly);

            expect(thumbnails().map(image => image.alt)).toEqual(assets.map(({ name }) => name));
            expect(tabStops()).toEqual(['Preview of chair.jpg']);
            expect(
                container.querySelector(
                    '[aria-label^="Reorder "], [aria-label^="Actions "], [role="button"], [aria-roledescription], [aria-describedby], [aria-disabled], [class*="cursor-grab"]',
                ),
            ).toBeNull();
        });

        it('starts no drag from a thumbnail', async () => {
            const onChange = vi.fn();
            renderAssets(onChange, [asset, secondAsset], readOnly);

            await pressKey(thumbnails()[0], 'Space');
            await pressKey(thumbnails()[0], 'ArrowRight');
            await pressKey(thumbnails()[0], 'Space');

            expect(container.querySelector('[aria-pressed], .opacity-50')).toBeNull();
            expect(onChange).not.toHaveBeenCalled();
        });

        it('adds and removes the controls when the permission changes', async () => {
            const onChange = vi.fn();
            renderAssets(onChange, [asset, secondAsset], editable);
            const [image] = thumbnails();
            const editableTabStops = [
                'Preview of chair.jpg',
                'Reorder chair.jpg',
                'Actions for chair.jpg',
                'Reorder table.jpg',
                'Actions for table.jpg',
                'Add asset',
            ];
            expect(tabStops()).toEqual(editableTabStops);

            renderAssets(onChange, [asset, secondAsset], readOnly);
            expect(tabStops()).toEqual(['Preview of chair.jpg']);
            expect(thumbnails()[0]).toBe(image);

            renderAssets(onChange, [asset, secondAsset], editable);
            expect(tabStops()).toEqual(editableTabStops);
            expect(byLabel('Reorder chair.jpg')?.className).toContain('cursor-grab');

            await pressKey(byLabel('Reorder chair.jpg')!, 'Space');
            expect(byLabel('Reorder chair.jpg')?.getAttribute('aria-pressed')).toBe('true');
            await pressKey(byLabel('Reorder chair.jpg')!, 'Escape');
            expect(onChange).not.toHaveBeenCalled();
        });

        it('cancels a drag when the permission is lost', async () => {
            layOutThumbnailsInRow();
            const onChange = vi.fn();
            renderAssets(onChange, [asset, secondAsset], editable);
            await pressKey(byLabel('Reorder chair.jpg')!, 'Space');
            await pressKey(byLabel('Reorder chair.jpg')!, 'ArrowRight');
            expect(container.querySelector('.opacity-50')).not.toBeNull();

            renderAssets(onChange, [asset, secondAsset], readOnly);
            expect(container.querySelector('.opacity-50')).toBeNull();

            await pressKey(document.body, 'Space');
            expect(onChange).not.toHaveBeenCalled();

            renderAssets(onChange, [asset, secondAsset], editable);
            expect(container.querySelector('[aria-pressed="true"], .opacity-50')).toBeNull();
        });
    });
});
