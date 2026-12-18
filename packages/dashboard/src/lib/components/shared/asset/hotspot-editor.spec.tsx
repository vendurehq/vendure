import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HotspotEditor, HotspotEditorProps, HotspotPosition } from './hotspot-editor.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const items = [
    { id: 'a', label: 'Frame' },
    { id: 'b', label: 'Handlebar', marker: 'H' },
    { id: 'c', label: 'Wheel' },
];

const i18n = setupI18n();
i18n.loadAndActivate({ locale: 'en', messages: {} });

let container: HTMLDivElement;
let root: Root;

function render(props: Partial<HotspotEditorProps> = {}) {
    const onSelectedIdChange = vi.fn();
    const onPositionChange = vi.fn();
    const allProps: HotspotEditorProps = {
        asset: { preview: '/assets/drawing.png', name: 'Drawing' },
        items,
        positions: {},
        selectedId: null,
        onSelectedIdChange,
        onPositionChange,
        ...props,
    };
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <HotspotEditor {...allProps} />
            </I18nProvider>,
        ),
    );
    // The drawing is 200 x 100 px at the viewport origin.
    container.querySelector('img')!.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100);
    const drawing = container.querySelector<HTMLButtonElement>('button[aria-label="Place hotspot"]')!;
    return { onSelectedIdChange, onPositionChange, drawing };
}

function fire(element: Element, type: string, init: MouseEventInit & { pointerId?: number } = {}) {
    act(() => {
        element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
    });
}

function key(element: Element, keyName: string, init: KeyboardEventInit = {}) {
    act(() => {
        element.dispatchEvent(
            new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...init }),
        );
    });
}

const marker = (id: string) => container.querySelector<HTMLButtonElement>(`[data-hotspot-id="${id}"]`)!;
const option = (id: string) =>
    container.querySelector<HTMLElement>(
        `[role="option"]:nth-child(${items.findIndex(i => i.id === id) + 1})`,
    )!;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

describe('HotspotEditor', () => {
    it('shows the source of the asset, and falls back to the preview', () => {
        render({ asset: { source: '/assets/source.svg', preview: '/assets/preview.png' } });
        expect(container.querySelector('img')!.getAttribute('src')).toBe('/assets/source.svg');

        render({ asset: { source: null, preview: '/assets/preview.png' } });
        expect(container.querySelector('img')!.getAttribute('src')).toBe('/assets/preview.png');
    });

    it('renders the SVG in an img element and never inlines it', () => {
        render({ asset: { preview: '/assets/drawing.svg' } });
        expect(container.querySelector('img')!.getAttribute('src')).toBe('/assets/drawing.svg');
        expect(container.querySelector('svg:not([class*="lucide"])')).toBeNull();
        expect(container.querySelector('script, object, iframe')).toBeNull();
    });

    it('labels each hotspot with its marker, or its index', () => {
        render({ positions: { a: { x: 10, y: 10 }, b: { x: 20, y: 20 } } });
        expect(marker('a').textContent).toBe('1');
        expect(marker('b').textContent).toBe('H');
        expect(marker('c')).toBeNull();
    });

    it('marks the controlled selection', () => {
        render({ selectedId: 'b' });
        const options = container.querySelectorAll('[role="option"]');
        expect([...options].map(o => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    });

    describe('place', () => {
        it('places the selected item at the click position, in percent', () => {
            const { onPositionChange, drawing } = render({ selectedId: 'a' });
            fire(drawing, 'click', { detail: 1, clientX: 50, clientY: 25 });
            expect(onPositionChange).toHaveBeenCalledWith('a', { x: 25, y: 25 });
        });

        it('clamps the position to the drawing', () => {
            const { onPositionChange, drawing } = render({ selectedId: 'a' });
            fire(drawing, 'click', { detail: 1, clientX: 400, clientY: -20 });
            expect(onPositionChange).toHaveBeenCalledWith('a', { x: 100, y: 0 });
        });

        it('does nothing without a selected item', () => {
            const { onPositionChange, drawing } = render({ selectedId: null });
            fire(drawing, 'click', { detail: 1, clientX: 50, clientY: 25 });
            expect(onPositionChange).not.toHaveBeenCalled();
        });

        it('places an unplaced item in the centre when the keyboard activates the drawing', () => {
            const { onPositionChange, drawing } = render({ selectedId: 'a' });
            fire(drawing, 'click', { detail: 0 });
            expect(onPositionChange).toHaveBeenCalledWith('a', { x: 50, y: 50 });
        });

        it('keeps a placed item where it is when the keyboard activates the drawing', () => {
            const { onPositionChange, drawing } = render({
                selectedId: 'a',
                positions: { a: { x: 10, y: 10 } },
            });
            fire(drawing, 'click', { detail: 0 });
            expect(onPositionChange).not.toHaveBeenCalled();
        });

        it('disables the drawing without a selected item', () => {
            const { drawing } = render({ selectedId: null });
            expect(drawing.disabled).toBe(true);
        });

        it('selects the focused item with Enter and Space', () => {
            const { onSelectedIdChange } = render();
            key(option('c'), 'Enter');
            expect(onSelectedIdChange).toHaveBeenLastCalledWith('c');
            key(option('a'), ' ');
            expect(onSelectedIdChange).toHaveBeenLastCalledWith('a');
        });

        it('puts only the selected item in the tab order', () => {
            render({ selectedId: 'b' });
            expect(['a', 'b', 'c'].map(id => option(id).tabIndex)).toEqual([-1, 0, -1]);
            render({ selectedId: null });
            expect(['a', 'b', 'c'].map(id => option(id).tabIndex)).toEqual([0, -1, -1]);
        });

        it('selects an item from the list', () => {
            const { onSelectedIdChange } = render();
            fire(container.querySelectorAll('[role="option"]')[2], 'click');
            expect(onSelectedIdChange).toHaveBeenCalledWith('c');
        });

        it('selects with the arrow keys, Home and End', () => {
            const { onSelectedIdChange } = render({ selectedId: 'b' });
            key(option('b'), 'ArrowDown');
            expect(onSelectedIdChange).toHaveBeenLastCalledWith('c');
            key(option('b'), 'ArrowUp');
            expect(onSelectedIdChange).toHaveBeenLastCalledWith('a');
            key(option('b'), 'End');
            expect(onSelectedIdChange).toHaveBeenLastCalledWith('c');
            key(option('b'), 'Home');
            expect(onSelectedIdChange).toHaveBeenLastCalledWith('a');
        });
    });

    describe('move', () => {
        const positions: Record<string, HotspotPosition> = { a: { x: 50, y: 50 } };

        it('moves a hotspot while it is dragged', () => {
            const { onPositionChange, onSelectedIdChange } = render({ positions });
            fire(marker('a'), 'pointerdown', { button: 0, clientX: 100, clientY: 50 });
            expect(onSelectedIdChange).toHaveBeenCalledWith('a');
            fire(marker('a'), 'pointermove', { clientX: 150, clientY: 80 });
            expect(onPositionChange).toHaveBeenLastCalledWith('a', { x: 75, y: 80 });
            fire(marker('a'), 'pointerup');
            onPositionChange.mockClear();
            fire(marker('a'), 'pointermove', { clientX: 10, clientY: 10 });
            expect(onPositionChange).not.toHaveBeenCalled();
        });

        it('does not place a second hotspot when a hotspot is clicked', () => {
            const { onPositionChange } = render({ positions, selectedId: 'a' });
            fire(marker('a'), 'click', { detail: 1, clientX: 100, clientY: 50 });
            expect(onPositionChange).not.toHaveBeenCalled();
        });

        it('moves a focused hotspot with the arrow keys', () => {
            const { onPositionChange } = render({ positions });
            key(marker('a'), 'ArrowRight');
            expect(onPositionChange).toHaveBeenLastCalledWith('a', { x: 51, y: 50 });
            key(marker('a'), 'ArrowUp', { shiftKey: true });
            expect(onPositionChange).toHaveBeenLastCalledWith('a', { x: 50, y: 40 });
        });
    });

    describe('remove', () => {
        const positions: Record<string, HotspotPosition> = { a: { x: 50, y: 50 } };
        const removeButton = () =>
            [...container.querySelectorAll('button')].find(b => b.textContent === 'Remove hotspot')!;

        it('clears the hotspot of the selected item with the button', () => {
            const { onPositionChange } = render({ positions, selectedId: 'a' });
            fire(removeButton(), 'click');
            expect(onPositionChange).toHaveBeenCalledWith('a', null);
        });

        it('disables the button when the selected item has no hotspot', () => {
            render({ positions, selectedId: 'b' });
            expect(removeButton().disabled).toBe(true);
        });

        it('clears the hotspot with the Delete key in the list', () => {
            const { onPositionChange } = render({ positions, selectedId: 'a' });
            key(option('a'), 'Delete');
            expect(onPositionChange).toHaveBeenCalledWith('a', null);
        });
    });

    it('follows the controlled positions', () => {
        render({ positions: { a: { x: 10, y: 20 } } });
        expect(marker('a').style.left).toBe('10%');
        expect(marker('a').style.top).toBe('20%');
        render({ positions: { a: { x: 30, y: 40 } } });
        expect(marker('a').style.left).toBe('30%');
        expect(marker('a').style.top).toBe('40%');
    });
});
