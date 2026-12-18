import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AssetLike, VendureImage } from './vendure-image.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

const chair: AssetLike = { id: '1', name: 'chair.jpg', preview: 'http://localhost/assets/chair.jpg' };
const desk: AssetLike = { id: '2', name: 'desk.jpg', preview: 'http://localhost/assets/desk.jpg' };

const render = (ui: ReactNode) => act(() => root.render(ui));
const image = () => container.querySelector('img');
const placeholder = () => container.querySelector('svg.lucide-image')?.parentElement;
const failImage = () => act(() => void image()?.dispatchEvent(new Event('error')));

afterEach(() => render(null));

describe('VendureImage', () => {
    // OSS-1622
    it('renders the image untouched until it fails, then shows the placeholder', () => {
        render(<VendureImage asset={chair} preset="tiny" />);
        expect(container.innerHTML).toBe(
            '<img alt="chair.jpg" class="rounded-sm" width="50" height="50" loading="lazy" ' +
                'src="http://localhost/assets/chair.jpg?preset=tiny">',
        );

        failImage();

        expect(image()).toBeNull();
        expect(placeholder()?.className).toContain('bg-muted');
        expect(placeholder()?.style.getPropertyValue('--vdr-image-width')).toBe('50px');
        expect(placeholder()?.style.getPropertyValue('--vdr-image-height')).toBe('50px');
    });

    it("lets the caller's size classes size the placeholder, like the image", () => {
        render(<VendureImage asset={chair} preset="small" className="size-full object-cover" />);

        failImage();

        const classes = placeholder()?.classList;
        expect(classes).toContain('size-full');
        expect(classes).not.toContain('w-(--vdr-image-width)');
        expect(classes).not.toContain('h-(--vdr-image-height)');
        // An inline width or height would win over the caller's classes.
        expect(placeholder()?.style.width).toBe('');
        expect(placeholder()?.style.height).toBe('');
    });

    it("calls the caller's onError, then shows the placeholder", () => {
        const onError = vi.fn(() => expect(image()).not.toBeNull());
        render(<VendureImage asset={chair} onError={onError} />);

        failImage();

        expect(onError).toHaveBeenCalledTimes(1);
        expect(placeholder()).toBeTruthy();
    });

    it("shows the caller's fallback when the image fails", () => {
        render(<VendureImage asset={chair} fallback={<span>No picture</span>} />);

        failImage();

        expect(container.innerHTML).toBe('<span>No picture</span>');
    });

    it('keeps the click handler on the placeholder', () => {
        const onClick = vi.fn();
        render(<VendureImage asset={chair} onClick={onClick} />);

        failImage();
        act(() => placeholder()?.click());

        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('tries again for a new asset, and again when the first one comes back', () => {
        render(<VendureImage asset={chair} />);
        failImage();
        expect(image()).toBeNull();

        render(<VendureImage asset={desk} />);
        expect(image()?.src).toBe(desk.preview);

        render(<VendureImage asset={chair} />);
        expect(image()?.src).toBe(chair.preview);
    });

    it('tries again when the URL of the same asset changes', () => {
        render(<VendureImage asset={chair} preset="tiny" />);
        failImage();
        expect(image()).toBeNull();

        render(<VendureImage asset={chair} preset="thumb" />);
        expect(image()?.src).toBe(`${chair.preview}?preset=thumb`);
    });
});
