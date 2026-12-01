import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssetFocalPointEditor, AssetFocalPointEditorProps } from './asset-focal-point-editor.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n();
i18n.loadAndActivate({ locale: 'en', messages: {} });

let container: HTMLDivElement;
let root: Root;

function render(props: Partial<AssetFocalPointEditorProps> = {}) {
    const onFocalPointChange = vi.fn();
    const onCancel = vi.fn();
    const allProps: AssetFocalPointEditorProps = {
        settingFocalPoint: true,
        focalPoint: { x: 0.25, y: 0.5 },
        width: 200,
        height: 100,
        onFocalPointChange,
        onCancel,
        ...props,
    };
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <AssetFocalPointEditor {...allProps}>
                    <img src="/assets/photo.png" alt="" />
                </AssetFocalPointEditor>
            </I18nProvider>,
        ),
    );
    // The canvas is the 200 x 100 px box around the image, at the viewport origin.
    container.querySelector('img')!.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100);
    const canvas = container.querySelector('button[aria-label="Place hotspot"]');
    return { onFocalPointChange, onCancel, canvas };
}

function fire(element: Element, type: string, init: MouseEventInit = {}) {
    act(() => {
        element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
    });
}

const marker = () => container.querySelector<HTMLButtonElement>('[data-hotspot-id="focal-point"]');
const confirm = () =>
    container.querySelector<HTMLButtonElement>('[data-testid="asset-focal-point-editor-confirm"]')!;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

describe('AssetFocalPointEditor', () => {
    it('shows the marker at the focal point, as a percentage of the image', () => {
        render();
        expect(marker()!.style.left).toBe('25%');
        expect(marker()!.style.top).toBe('50%');
    });

    it('starts at the centre when there is no focal point', () => {
        render({ focalPoint: undefined });
        expect(marker()!.style.left).toBe('50%');
        expect(marker()!.style.top).toBe('50%');
    });

    it('shows the image but no marker and no buttons when not setting the focal point', () => {
        render({ settingFocalPoint: false });
        expect(container.querySelector('img')).not.toBeNull();
        expect(marker()).toBeNull();
        expect(confirm()).toBeNull();
    });

    it('moves the marker when the user drags it, and confirms a fraction from 0 to 1', () => {
        const { onFocalPointChange } = render();
        fire(marker()!, 'pointerdown', { button: 0, clientX: 50, clientY: 50 });
        fire(marker()!, 'pointermove', { clientX: 150, clientY: 20 });
        fire(marker()!, 'pointerup');
        expect(marker()!.style.left).toBe('75%');
        expect(marker()!.style.top).toBe('20%');
        fire(confirm(), 'click');
        expect(onFocalPointChange).toHaveBeenCalledWith({ x: 0.75, y: 0.2 });
    });

    it('moves the marker when the user clicks the image', () => {
        const { onFocalPointChange, canvas } = render();
        fire(canvas!, 'click', { detail: 1, clientX: 100, clientY: 10 });
        fire(confirm(), 'click');
        expect(onFocalPointChange).toHaveBeenCalledWith({ x: 0.5, y: 0.1 });
    });

    it('confirms the unchanged focal point', () => {
        const { onFocalPointChange } = render();
        fire(confirm(), 'click');
        expect(onFocalPointChange).toHaveBeenCalledWith({ x: 0.25, y: 0.5 });
    });

    it('keeps the marker when the user presses Delete on it', () => {
        render();
        act(() => {
            marker()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        });
        expect(marker()).not.toBeNull();
    });

    it('calls onCancel', () => {
        const { onCancel } = render();
        const cancel = [...container.querySelectorAll('button')].find(b => b.textContent === 'Cancel')!;
        fire(cancel, 'click');
        expect(onCancel).toHaveBeenCalled();
    });
});
