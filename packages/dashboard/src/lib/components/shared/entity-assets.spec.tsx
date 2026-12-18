import { AssetFragment } from '@/vdb/graphql/fragments.js';
import type { DndContextProps, DragEndEvent } from '@dnd-kit/core';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act, type ComponentProps, StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
        // The time between two real key presses
        await new Promise(resolve => setTimeout(resolve));
    });

const pointer = (target: EventTarget, type: string, clientX: number, pointerId = 1) =>
    act(async () => {
        // jsdom in Vitest has no PointerEvent
        const event = new MouseEvent(type, {
            clientX,
            clientY: 32,
            button: 0,
            bubbles: true,
            cancelable: true,
        });
        target.dispatchEvent(Object.assign(event, { isPrimary: pointerId === 1, pointerId }));
        await new Promise(resolve => setTimeout(resolve));
    });

// jsdom has no layout. Put the thumbnails in a row, 72px apart.
const layOutThumbnailsInRow = () =>
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const tile = this.matches('.group') ? this : this.parentElement;
        const index = tile?.matches('.group') ? Array.from(tile.parentElement!.children).indexOf(tile) : 0;
        return new DOMRect(index * 72, 0, 64, 64);
    });

// jsdom does not scroll, and has no function for it.
const missingScrollFunctions = ['scrollIntoView', 'scrollBy'].filter(name => !(name in Element.prototype));
beforeAll(() => {
    for (const name of missingScrollFunctions) {
        Object.defineProperty(Element.prototype, name, { value: () => undefined, configurable: true });
    }
});
afterAll(() => {
    for (const name of missingScrollFunctions) {
        Reflect.deleteProperty(Element.prototype, name);
    }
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

    // OSS-1921 — the keys stopped scrolling the compact list at the edge of a tile, so its padding,
    // which holds the focus ring of the first row, stayed hidden.
    describe('keyboard scrolling', () => {
        const threeAssets = [asset, secondAsset, { ...asset, id: '3', name: 'lamp.jpg' }];
        // The thumbnails lie in one row, 0 to 64. A scroll area shows `top` to `top + 100`, with
        // 12px padding on each side. Returns how far each move scrolled it.
        const scrollOnMove = async (area: HTMLElement, top: number) => {
            Object.assign(area.style, { overflow: 'auto', padding: '12px' });
            // Own functions on the area: a spy on it would change the shared one of all elements.
            const scrollBy = vi.fn<(options: ScrollToOptions) => void>();
            Object.defineProperties(area, {
                getBoundingClientRect: { value: () => new DOMRect(0, top, 300, 100), configurable: true },
                scrollBy: { value: scrollBy, configurable: true },
            });
            const reorder = byLabel('Reorder chair.jpg')!;

            await pressKey(reorder, 'Space');
            await pressKey(reorder, 'ArrowRight');
            await pressKey(reorder, 'Escape');
            return scrollBy.mock.calls.map(([options]) => options.top);
        };

        describe('in the compact list', () => {
            const scrollListOnMove = (top: number) => {
                layOutThumbnailsInRow();
                renderAssets(vi.fn(), threeAssets, { compact: true, updatePermissions: true });
                const list = byLabel('Reorder chair.jpg')!.closest<HTMLElement>('.overflow-auto')!;
                return scrollOnMove(list, top);
            };

            it('shows the padding above the first row', async () => {
                expect(await scrollListOnMove(0)).toEqual([-12]);
            });

            it('shows the padding below the last row', async () => {
                expect(await scrollListOnMove(-40)).toEqual([16]);
            });

            it('does not scroll for a tile that is already in view', async () => {
                expect(await scrollListOnMove(-18)).toEqual([0]);
            });
        });

        it.each([{ compact: false }, { compact: true }])(
            'leaves the padding of a scroll area around the component alone: %o',
            async ({ compact }) => {
                layOutThumbnailsInRow();
                act(() =>
                    root.render(
                        <I18nProvider i18n={i18n}>
                            <div data-testid="page">
                                <EntityAssets
                                    assets={threeAssets}
                                    featuredAsset={asset}
                                    compact={compact}
                                    onChange={vi.fn()}
                                />
                            </div>
                        </I18nProvider>,
                    ),
                );
                const page = container.querySelector<HTMLElement>('[data-testid="page"]')!;

                // Called once: the page is one of the areas that the move visits.
                expect(await scrollOnMove(page, 0)).toEqual([0]);
            },
        );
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

        describe('when the permission is lost', () => {
            const assets = [asset, secondAsset, { ...asset, id: '3', name: 'lamp.jpg' }];
            const onChange = vi.fn();
            const onResize = vi.fn();
            const setPermission = (updatePermissions: boolean) =>
                renderAssets(onChange, assets, { compact, updatePermissions });
            const reorder = () => byLabel('Reorder chair.jpg')!;
            const draggedParts = () =>
                container.querySelector(
                    '[aria-pressed="true"], .opacity-50, .cursor-grabbing, [style*="translate"]',
                );
            const previewDialog = () => container.querySelector('[data-testid="preview-dialog"]');
            // True when no listener took the key
            const isKeyFree = (code: string) =>
                document.activeElement!.dispatchEvent(
                    new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true }),
                );
            // jsdom does not activate a button from keys. This follows Chrome: Enter clicks on each key
            // down, Space arms the button on key down and clicks on key up.
            let armed: Element | null = null;
            const keyDown = (code: 'Space' | 'Enter', repeat = false) =>
                act(() => {
                    const target = document.activeElement as HTMLElement;
                    const isAllowed = target.dispatchEvent(
                        new KeyboardEvent('keydown', {
                            code,
                            key: code === 'Space' ? ' ' : code,
                            repeat,
                            bubbles: true,
                            cancelable: true,
                        }),
                    );
                    if (isAllowed && target.tagName === 'BUTTON') {
                        if (code === 'Enter') {
                            target.click();
                        } else {
                            armed = target;
                        }
                    }
                });
            const keyUp = (code: 'Space' | 'Enter') =>
                act(() => {
                    const target = document.activeElement as HTMLElement;
                    const isAllowed = target.dispatchEvent(
                        new KeyboardEvent('keyup', { code, bubbles: true, cancelable: true }),
                    );
                    if (isAllowed && code === 'Space' && armed === target) {
                        target.click();
                    }
                    armed = null;
                });
            // Counts the listeners that were added to the document and the window and are still there.
            // A listener with an abort signal counts until its signal aborts.
            const trackListeners = () => {
                const active: Array<{
                    target: EventTarget;
                    type: string;
                    listener: unknown;
                    signal?: AbortSignal;
                }> = [];
                // The component uses the global window, and dnd-kit the window of the document.
                for (const target of new Set<EventTarget>([document, window, document.defaultView!])) {
                    const add = target.addEventListener;
                    const remove = target.removeEventListener;
                    vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
                        const signal = typeof options === 'object' ? options.signal : undefined;
                        active.push({ target, type, listener, signal });
                        Reflect.apply(add, target, [type, listener, options]);
                    });
                    vi.spyOn(target, 'removeEventListener').mockImplementation((type, listener, options) => {
                        const index = active.findIndex(
                            entry =>
                                entry.target === target && entry.type === type && entry.listener === listener,
                        );
                        if (index >= 0) {
                            active.splice(index, 1);
                        }
                        Reflect.apply(remove, target, [type, listener, options]);
                    });
                }
                return () => active.filter(({ signal }) => !signal?.aborted).map(({ type }) => type);
            };

            // The time between two real key presses
            const flushTimers = () => act(() => new Promise<void>(resolve => setTimeout(resolve)));

            beforeEach(() => {
                onChange.mockClear();
                onResize.mockClear();
                layOutThumbnailsInRow();
                window.addEventListener('resize', onResize);
                setPermission(true);
            });
            afterEach(() => {
                window.removeEventListener('resize', onResize);
                act(() => root.render(null));
            });

            const moveWithKeyboard = async () => {
                act(() => reorder().focus());
                await pressKey(reorder(), 'Space');
                await pressKey(reorder(), 'ArrowRight');
            };
            const moveWithPointer = async () => {
                await pointer(reorder(), 'pointerdown', 32);
                await pointer(document, 'pointermove', 40);
                await pointer(document, 'pointermove', 104);
            };
            const drags = [
                ['keyboard', moveWithKeyboard, () => pressKey(document.activeElement!, 'Space')],
                ['pointer', moveWithPointer, () => pointer(document, 'pointerup', 104)],
            ] as const;

            it.each(drags)('drops nothing from a %s drag', async (_, move, release) => {
                await move();
                expect(draggedParts()).not.toBeNull();

                setPermission(false);
                expect(draggedParts()).toBeNull();

                await release();
                expect(onChange).not.toHaveBeenCalled();
            });

            it.each(drags)(
                'drops nothing from a %s drag when the permission is back before the release',
                async (_, move, release) => {
                    await move();
                    setPermission(false);
                    setPermission(true);
                    expect(draggedParts()).toBeNull();

                    await release();
                    expect(onChange).not.toHaveBeenCalled();

                    // The next drag needs no extra key or click, and changes the order once.
                    await move();
                    await (move === moveWithKeyboard
                        ? pressKey(reorder(), 'Space')
                        : pointer(document, 'pointerup', 104));
                    expect(onChange.mock.calls).toEqual([
                        [{ assetIds: ['2', '1', '3'], featuredAssetId: '1' }],
                    ]);
                },
            );

            // Other components on the page also listen for a resize.
            it.each(drags)('sends no resize event for a %s drag', async (_, move) => {
                await move();
                setPermission(false);

                expect(onResize).not.toHaveBeenCalled();
            });

            it('ignores a drop that arrives late', async () => {
                const drop = { active: { id: '1' }, over: { id: '2' } } as DragEndEvent;
                await moveWithKeyboard();
                const lateDropHandler = dropHandler;

                setPermission(false);
                act(() => dropHandler?.(drop));
                act(() => lateDropHandler?.(drop));
                setPermission(true);
                act(() => dropHandler?.(drop));
                act(() => lateDropHandler?.(drop));
                expect(onChange).not.toHaveBeenCalled();

                // A new drag changes the order once.
                await moveWithKeyboard();
                await pressKey(reorder(), 'Space');
                expect(onChange.mock.calls).toEqual([[{ assetIds: ['2', '1', '3'], featuredAssetId: '1' }]]);
            });

            it('ignores the old pointer during a new keyboard drag', async () => {
                await moveWithPointer();
                setPermission(false);
                setPermission(true);

                await moveWithKeyboard();
                await pointer(document, 'pointermove', 180);
                await pointer(document, 'pointerup', 180);
                expect(reorder().getAttribute('aria-pressed')).toBe('true');
                expect(onChange).not.toHaveBeenCalled();

                await pressKey(reorder(), 'Space');
                expect(onChange.mock.calls).toEqual([[{ assetIds: ['2', '1', '3'], featuredAssetId: '1' }]]);
            });

            it('follows only the pointer that started the drag', async () => {
                await moveWithPointer();
                const transform = reorder().closest<HTMLElement>('.group')!.style.transform;

                await pointer(document, 'pointermove', 180, 2);
                await pointer(document, 'pointerup', 180, 2);
                expect(reorder().closest<HTMLElement>('.group')!.style.transform).toBe(transform);
                expect(draggedParts()).not.toBeNull();
                expect(onChange).not.toHaveBeenCalled();

                await pointer(document, 'pointerup', 104);
                expect(onChange.mock.calls).toEqual([[{ assetIds: ['2', '1', '3'], featuredAssetId: '1' }]]);
            });

            it.each([
                ['Escape', () => pressKey(document.body, 'Escape')],
                ['a window resize', () => act(() => window.dispatchEvent(new Event('resize')))],
                [
                    'a hidden page',
                    () => act(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))),
                ],
                ['a cancelled pointer', () => pointer(document, 'pointercancel', 104)],
            ])('cancels a pointer drag on %s', async (_, cancel) => {
                const listeners = trackListeners();
                await moveWithPointer();

                await cancel();
                expect(draggedParts()).toBeNull();
                expect(listeners()).toEqual([]);

                await pointer(document, 'pointerup', 104);
                expect(onChange).not.toHaveBeenCalled();
            });

            it.each(['Tab', 'Escape', 'ArrowRight', 'Space', 'Enter'])(
                'takes no %s key after a keyboard drag',
                async code => {
                    await moveWithKeyboard();
                    setPermission(false);

                    expect(isKeyFree(code)).toBe(true);
                },
            );

            it('takes no key when the permission changes right after the pick-up', async () => {
                act(() => reorder().focus());
                for (const updatePermissions of [false, true, false]) {
                    act(() => {
                        byLabel('Reorder chair.jpg')?.dispatchEvent(
                            new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true }),
                        );
                    });
                    setPermission(updatePermissions);
                }
                await flushTimers();

                expect(isKeyFree('Tab')).toBe(true);
                expect(isKeyFree('Space')).toBe(true);
                expect(onChange).not.toHaveBeenCalled();
            });

            it.each(['keyboard', 'pointer'])('does not stop the %s drag of another instance', async type => {
                const render = (updatePermissions: boolean) =>
                    act(() =>
                        root.render(
                            <I18nProvider i18n={i18n}>
                                <EntityAssets assets={assets} {...{ compact, updatePermissions, onChange }} />
                                <section>
                                    <EntityAssets assets={assets} compact={compact} onChange={onChange} />
                                </section>
                            </I18nProvider>,
                        ),
                    );
                render(true);
                const other = container.querySelector('section [aria-label="Reorder chair.jpg"]')!;
                if (type === 'keyboard') {
                    await pressKey(other, 'Space');
                    await pressKey(other, 'ArrowRight');
                } else {
                    await pointer(other, 'pointerdown', 32);
                    await pointer(document, 'pointermove', 40);
                    await pointer(document, 'pointermove', 104);
                }

                render(false);
                expect(other.getAttribute('aria-pressed')).toBe('true');

                await (type === 'keyboard' ? pressKey(other, 'Space') : pointer(document, 'pointerup', 104));
                expect(onChange.mock.calls.map(([value]) => value.assetIds)).toEqual([['2', '1', '3']]);
            });

            it.each(['Reorder table.jpg', 'Actions for table.jpg', 'Add asset'])(
                'moves focus from "%s" to the featured preview',
                label => {
                    const control = byLabel(label) ?? addAssetButton()!;
                    act(() => control.focus());
                    expect(document.activeElement).toBe(control);

                    setPermission(false);

                    expect(document.activeElement).toBe(featured());
                    expect(previewDialog()).toBeNull();
                },
            );

            it('leaves focus that is outside the component', () => {
                const outside = document.body.appendChild(document.createElement('button'));
                act(() => reorder().focus());
                act(() => outside.focus());

                setPermission(false);
                expect(document.activeElement).toBe(outside);

                act(() => outside.blur());
                setPermission(true);
                setPermission(false);
                expect(document.activeElement).toBe(document.body);
                outside.remove();
            });

            describe.each(['Space', 'Enter'] as const)('%s on the featured preview', code => {
                it('opens nothing while the key that picked the asset up is still held', async () => {
                    act(() => reorder().focus());
                    keyDown(code);
                    await flushTimers();
                    setPermission(false);
                    expect(document.activeElement).toBe(featured());

                    keyDown(code, true);
                    keyDown(code, true);
                    keyUp(code);
                    expect(previewDialog()).toBeNull();

                    keyDown(code);
                    keyUp(code);
                    expect(previewDialog()).not.toBeNull();
                });

                it('opens the preview with the first new press', async () => {
                    await moveWithKeyboard();
                    setPermission(false);

                    keyDown(code);
                    keyUp(code);
                    expect(previewDialog()).not.toBeNull();
                });
            });

            it('opens the preview with the first click of assistive technology', async () => {
                await moveWithKeyboard();
                setPermission(false);

                // This click has no key press and no click count.
                act(() => featured().click());
                expect(previewDialog()).not.toBeNull();
            });

            it.each(drags)('stops a %s drag when the component unmounts', async (_, move) => {
                await move();
                act(() => root.render(null));

                expect(isKeyFree('Tab')).toBe(true);
                await pointer(document, 'pointerup', 104);
                expect(onChange).not.toHaveBeenCalled();
            });

            describe.each(drags)('a %s drag', (type, move) => {
                it.each([
                    ['the permission is lost', () => setPermission(false)],
                    ['the component unmounts', () => act(() => root.render(null))],
                ])('leaves no listener when %s, before the release', async (_, stop) => {
                    const listeners = trackListeners();
                    await move();
                    expect(listeners()).toEqual(
                        expect.arrayContaining([type === 'keyboard' ? 'keydown' : 'pointermove', 'resize']),
                    );

                    stop();
                    expect(listeners()).toEqual([]);
                    // The window takes no default action from the page.
                    for (const name of ['contextmenu', 'dragstart']) {
                        expect(window.dispatchEvent(new Event(name, { cancelable: true }))).toBe(true);
                    }
                });

                it('lets the page take clicks and text selection when the permission is lost', async () => {
                    const outside = document.body.appendChild(document.createElement('button'));
                    outside.textContent = 'Outside';
                    const onClick = vi.fn();
                    outside.addEventListener('click', onClick);
                    try {
                        await move();

                        setPermission(false);
                        act(() => outside.click());
                        document.getSelection()!.selectAllChildren(outside);
                        // jsdom does not report a selection change on its own.
                        act(() => {
                            document.dispatchEvent(new Event('selectionchange'));
                        });

                        expect(onClick).toHaveBeenCalledOnce();
                        expect(document.getSelection()!.toString()).toBe('Outside');
                    } finally {
                        document.getSelection()!.removeAllRanges();
                        outside.remove();
                    }
                });
            });

            // The browser fires a click after the release of a pointer drag. Chrome gives it the id of
            // the pointer, and -1 to a click from a key or assistive technology.
            describe('the click after a pointer drag', () => {
                const onPageClick = vi.fn();
                const click = (target: Element, pointerId: number) =>
                    act(() => {
                        const event = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
                        target.dispatchEvent(Object.assign(event, { pointerId }));
                    });
                // A real click: press, release and the click on one element
                const pointerClick = async (target: Element, pointerId: number) => {
                    await pointer(target, 'pointerdown', 32, pointerId);
                    await pointer(target, 'pointerup', 32, pointerId);
                    click(target, pointerId);
                };
                const preview = () => container.querySelector('[aria-label^="Preview of "]')!;

                beforeEach(() => {
                    onPageClick.mockClear();
                    document.body.addEventListener('click', onPageClick);
                });
                afterEach(() => document.body.removeEventListener('click', onPageClick));

                describe.each([
                    ['a drop', () => pointer(document, 'pointerup', 104)],
                    [
                        'Escape',
                        async () => {
                            await pressKey(document.body, 'Escape');
                            await pointer(document, 'pointerup', 104);
                        },
                    ],
                ])('after %s', (_, release) => {
                    it.each([
                        ['the preview', preview],
                        ['a Reorder control', () => byLabel('Reorder table.jpg')!],
                    ])('reaches neither %s nor the page', async (__, target) => {
                        await moveWithPointer();
                        await release();

                        click(target(), 1);
                        expect(onPageClick).not.toHaveBeenCalled();
                        expect(previewDialog()).toBeNull();
                    });

                    it('lets the next click through', async () => {
                        await moveWithPointer();
                        await release();
                        click(preview(), 1);

                        await pointerClick(preview(), 1);
                        expect(onPageClick).toHaveBeenCalledOnce();
                        expect(previewDialog()).not.toBeNull();
                    });
                });

                it('lets the next click through when the release gave none', async () => {
                    await moveWithPointer();
                    await pointer(document, 'pointerup', 104);

                    await pointerClick(preview(), 1);
                    expect(onPageClick).toHaveBeenCalledOnce();
                    expect(previewDialog()).not.toBeNull();
                });

                it('lets a key or assistive click through during the drag and after it', async () => {
                    await moveWithPointer();
                    click(preview(), -1);
                    expect(onPageClick).toHaveBeenCalledOnce();

                    await pointer(document, 'pointerup', 104);
                    click(preview(), 1);
                    click(preview(), -1);
                    expect(onPageClick).toHaveBeenCalledTimes(2);
                });

                it('lets the click of another pointer through', async () => {
                    await moveWithPointer();
                    await pointerClick(preview(), 2);
                    expect(onPageClick).toHaveBeenCalledOnce();

                    await pointer(document, 'pointerup', 104);
                    click(byLabel('Reorder table.jpg')!, 1);
                    expect(onPageClick).toHaveBeenCalledOnce();
                });

                // As with dnd-kit's own sensor, the release after a revoke is an ordinary click.
                it('lets the release click through when the permission is lost', async () => {
                    await moveWithPointer();
                    setPermission(false);
                    await pointer(document, 'pointerup', 104);

                    click(preview(), 1);
                    expect(onPageClick).toHaveBeenCalledOnce();
                    expect(previewDialog()).not.toBeNull();
                });

                it('lets clicks in another instance through', async () => {
                    act(() =>
                        root.render(
                            <I18nProvider i18n={i18n}>
                                <EntityAssets {...{ assets, compact, onChange }} featuredAsset={asset} />
                                <section>
                                    <EntityAssets {...{ assets, compact, onChange }} featuredAsset={asset} />
                                </section>
                            </I18nProvider>,
                        ),
                    );
                    await moveWithPointer();
                    await pointer(document, 'pointerup', 104);

                    click(container.querySelector('section [aria-label^="Preview of "]')!, 1);
                    expect(onPageClick).toHaveBeenCalledOnce();
                });

                it('leaves no listener after the click', async () => {
                    const listeners = trackListeners();
                    await moveWithPointer();
                    await pointer(document, 'pointerup', 104);
                    click(preview(), 1);

                    expect(listeners()).toEqual([]);
                });
            });
        });
    });
});
