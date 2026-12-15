import { AssetFragment } from '@/vdb/graphql/fragments.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import userEvent from '@testing-library/user-event';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EntityAssets } from './entity-assets.js';

const asset = {
    id: '1',
    name: 'chair.jpg',
    preview: 'http://localhost/assets/preview/chair.jpg',
    source: 'http://localhost/assets/source/chair.jpg',
    width: 800,
    height: 600,
    focalPoint: null,
} as AssetFragment;

// The real dialog loads its assets over the API. This one only picks the asset above.
vi.mock('./asset/asset-picker-dialog.js', () => ({
    AssetPickerDialog: ({ onSelect }: { onSelect: (assets: AssetFragment[]) => void }) => (
        <button type="button" data-testid="picker" onClick={() => onSelect([asset])} />
    ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

const onChange = vi.fn();
const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());

function renderAssets(props: Partial<ComponentProps<typeof EntityAssets>> = {}) {
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <form onSubmit={onSubmit}>
                    <EntityAssets compact onChange={onChange} {...props} />
                </form>
            </I18nProvider>,
        ),
    );
}

const slot = () => container.querySelector<HTMLElement>('[data-testid="entity-assets-featured"]')!;
const placeholder = () => slot().firstElementChild as HTMLElement;
const picker = () => container.querySelector<HTMLElement>('[data-testid="picker"]');
const click = (element: HTMLElement | null) => act(() => element?.click());

afterEach(() => {
    act(() => root.render(null));
    vi.clearAllMocks();
});

// OSS-1920 — the empty featured slot was a div that opened the picker, also when read-only.
describe('EntityAssets, compact with no featured asset', () => {
    it.each([
        { name: 'no assets', assets: [] },
        { name: 'assets but none featured', assets: [asset] },
    ])('opens the picker from a named button: $name', ({ assets }) => {
        renderAssets({ assets });

        expect(placeholder().tagName).toBe('BUTTON');
        expect(placeholder().getAttribute('type')).toBe('button');
        expect(placeholder().getAttribute('aria-label')).toBe('Add asset');
        expect(picker()).toBeNull();

        click(placeholder());

        expect(picker()).not.toBeNull();
        expect(onSubmit).not.toHaveBeenCalled();
        expect(onChange).not.toHaveBeenCalled();
    });

    it.each([
        { name: 'Enter', key: '{Enter}' },
        { name: 'Space', key: ' ' },
    ])('opens the picker with $name', async ({ key }) => {
        const user = userEvent.setup();
        renderAssets();

        await act(() => user.tab());
        expect(document.activeElement).toBe(placeholder());
        await act(() => user.keyboard(key));

        expect(picker()).not.toBeNull();
        expect(onSubmit).not.toHaveBeenCalled();
        expect(onChange).not.toHaveBeenCalled();
    });

    it.each([
        { name: 'Enter', key: '{Enter}' },
        { name: 'Space', key: ' ' },
    ])('takes no focus and ignores $name when read-only', async ({ key }) => {
        const user = userEvent.setup();
        renderAssets({ updatePermissions: false });

        await act(() => user.tab());
        expect(slot().contains(document.activeElement)).toBe(false);
        await act(() => user.keyboard(key));

        expect(picker()).toBeNull();
        expect(onSubmit).not.toHaveBeenCalled();
        expect(onChange).not.toHaveBeenCalled();
    });

    it('keeps the separate Add asset button', () => {
        renderAssets();
        const addAsset = Array.from(container.querySelectorAll('button')).filter(
            button => button.textContent === 'Add asset' && !slot().contains(button),
        );

        expect(addAsset).toHaveLength(1);
        click(addAsset[0]);
        expect(picker()).not.toBeNull();
    });

    it.each([
        { name: 'no assets', assets: [] },
        { name: 'assets but none featured', assets: [asset] },
    ])('shows an inert placeholder when read-only: $name', ({ assets }) => {
        renderAssets({ assets, updatePermissions: false });

        expect(slot().querySelector('svg')).not.toBeNull();
        expect(slot().querySelector('button, [role="button"], [tabindex]')).toBeNull();
        expect(slot().querySelector('.cursor-pointer')).toBeNull();

        click(placeholder());

        expect(picker()).toBeNull();
        expect(onChange).not.toHaveBeenCalled();
    });

    it('closes the picker when the field becomes read-only, and does not open it again', () => {
        renderAssets();
        click(placeholder());
        expect(picker()).not.toBeNull();

        renderAssets({ updatePermissions: false });
        expect(picker()).toBeNull();

        renderAssets();
        expect(picker()).toBeNull();
        expect(onChange).not.toHaveBeenCalled();
    });

    // Both layouts share the picker.
    it('closes the picker of the standard layout when the field becomes read-only', () => {
        renderAssets({ compact: false });
        click(container.querySelector('button'));
        expect(picker()).not.toBeNull();

        renderAssets({ compact: false, updatePermissions: false });
        expect(picker()).toBeNull();

        renderAssets({ compact: false });
        expect(picker()).toBeNull();
    });

    describe('focus after a pick from the empty slot', () => {
        const addAssetButton = () =>
            Array.from(container.querySelectorAll('button')).find(
                button => button.textContent === 'Add asset',
            );
        const pickWithKeyboard = async () => {
            const user = userEvent.setup();
            act(() => placeholder().focus());
            await act(() => user.keyboard('{Enter}'));
            act(() => picker()?.focus());
            await act(() => user.keyboard('{Enter}'));
        };

        it('moves to the Add asset button, because the image replaces the slot', async () => {
            renderAssets();
            await pickWithKeyboard();

            expect(document.activeElement).toBe(addAssetButton());
            expect(onChange).toHaveBeenCalledTimes(1);
            expect(onSubmit).not.toHaveBeenCalled();
        });

        it('stays on a field that took the focus', async () => {
            const field = document.body.appendChild(document.createElement('input'));
            onChange.mockImplementationOnce(() => field.focus());
            renderAssets();
            await pickWithKeyboard();

            expect(document.activeElement).toBe(field);
            field.remove();
        });

        it('does not move later when the pick made the field read-only', async () => {
            onChange.mockImplementationOnce(() => renderAssets({ updatePermissions: false }));
            renderAssets();
            await pickWithKeyboard();
            expect(document.activeElement).toBe(document.body);

            renderAssets();
            expect(document.activeElement).toBe(document.body);
        });

        it('does not move on load or when only the props change', () => {
            renderAssets();
            renderAssets({ assets: [asset], featuredAsset: asset });

            expect(document.activeElement).toBe(document.body);
        });
    });

    it('still adds the picked asset as the featured asset', () => {
        renderAssets();
        click(placeholder());
        click(picker());

        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith({ assetIds: ['1'], featuredAssetId: '1' });
        expect(slot().querySelector('img')).not.toBeNull();
        expect(picker()).toBeNull();
    });
});
