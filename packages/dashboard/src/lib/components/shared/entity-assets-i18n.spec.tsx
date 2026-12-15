import { AssetFragment } from '@/vdb/graphql/fragments.js';
import { type Messages, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { userEvent } from '@testing-library/user-event';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { EntityAssets } from './entity-assets.js';

// The real catalogs, so the test fails when an entry is missing, empty or swapped.
const catalogs = import.meta.glob<{ messages: Messages }>('../../../i18n/locales/{en,de,ar}.po');

type Locale = 'en' | 'de' | 'ar';

async function loadI18n(locale: Locale) {
    const { messages } = await catalogs[`../../../i18n/locales/${locale}.po`]();
    const i18n = setupI18n();
    i18n.loadAndActivate({ locale, messages });
    return i18n;
}

function makeAsset(id: string, name: string) {
    return {
        id,
        name,
        preview: `http://localhost/assets/preview/${name}`,
        source: `http://localhost/assets/source/${name}`,
        width: 800,
        height: 600,
        focalPoint: null,
    } as AssetFragment;
}

const chair = makeAsset('1', 'chair.jpg');
const table = makeAsset('2', 'table.jpg');

// jsdom gaps, filled only while this suite runs.
const globals = globalThis as {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
    CSS?: typeof CSS;
    PointerEvent?: typeof PointerEvent;
};
const saved = { ...globals, escape: globals.CSS?.escape };

beforeAll(() => {
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    // The design system's popup alignment uses CSS.escape.
    globals.CSS ??= {} as typeof CSS;
    globals.CSS.escape ??= (value: string) => value.replace(/[^\w-]/g, char => `\\${char}`);
    // Base UI creates a PointerEvent for keyboard presses on menu items.
    globals.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;
});

afterAll(() => {
    globals.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
    globals.PointerEvent = saved.PointerEvent;
    if (saved.CSS) {
        saved.CSS.escape = saved.escape as typeof CSS.escape;
    }
    globals.CSS = saved.CSS;
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
});

async function renderAssets(
    locale: Locale,
    onChange: (change: unknown) => void = () => undefined,
    compact = false,
) {
    const i18n = await loadI18n(locale);
    await act(async () =>
        root.render(
            <I18nProvider i18n={i18n}>
                <EntityAssets
                    assets={[chair, table]}
                    featuredAsset={chair}
                    compact={compact}
                    onChange={onChange}
                />
            </I18nProvider>,
        ),
    );
}

// Base UI opens the menu and moves the focus in animation frames. Wait for what a user sees.
async function waitUntil(condition: () => boolean) {
    const deadline = Date.now() + 2000;
    while (!condition()) {
        if (Date.now() > deadline) {
            throw new Error('Timed out waiting for the menu');
        }
        await act(() => new Promise(resolve => setTimeout(resolve, 10)));
    }
}

// One menu trigger for each thumbnail, in the order of the assets.
const menuTriggers = () => [...container.querySelectorAll<HTMLElement>('button[aria-haspopup="menu"]')];
const openMenu = () => document.querySelector<HTMLElement>('[role="menu"][data-open]');
const menuItems = () => [...(openMenu()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

async function openMenuWithKeyboard(index: number, user: ReturnType<typeof userEvent.setup>) {
    const trigger = menuTriggers()[index];
    trigger.focus();
    await user.keyboard('{Enter}');
    await waitUntil(() => menuItems().length === 3 && document.activeElement === menuItems()[0]);
    return trigger;
}

describe('EntityAssets thumbnail menu translations', () => {
    // OSS-1922 — "Set as featured asset" and "Remove asset" stayed in English in other languages.
    it.each([
        ['en', ['Preview', 'Set as featured asset', 'Remove asset']],
        ['de', ['Vorschau', 'Als Haupt-Asset festlegen', 'Asset entfernen']],
        ['ar', ['معاينة', 'تعيين كملف مميز', 'إزالة الملف']],
    ] as const)('shows the %s labels in order, with the featured action disabled', async (locale, labels) => {
        const user = userEvent.setup();
        await renderAssets(locale);
        await openMenuWithKeyboard(0, user);

        const items = menuItems();
        expect(items.map(item => item.textContent?.trim())).toEqual(labels);
        expect(items[1].getAttribute('aria-disabled')).toBe('true');
        expect(items[2].getAttribute('aria-disabled')).not.toBe('true');
    });

    it('shows the translated labels in the compact layout', async () => {
        const user = userEvent.setup();
        await renderAssets('de', undefined, true);
        await openMenuWithKeyboard(0, user);

        expect(menuItems().map(item => item.textContent?.trim())).toEqual([
            'Vorschau',
            'Als Haupt-Asset festlegen',
            'Asset entfernen',
        ]);
    });

    it('sets another asset as featured with the keyboard', async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        await renderAssets('de', onChange);
        await openMenuWithKeyboard(1, user);

        const setAsFeatured = menuItems()[1];
        expect(setAsFeatured.getAttribute('aria-disabled')).not.toBe('true');
        await user.keyboard('{ArrowDown}');
        expect(document.activeElement).toBe(setAsFeatured);
        await user.keyboard('{Enter}');
        await waitUntil(() => openMenu() === null);

        expect(onChange).toHaveBeenCalledOnce();
        expect(onChange).toHaveBeenCalledWith({ assetIds: ['1', '2'], featuredAssetId: '2' });
    });

    it('removes the featured asset from the list and features the next one', async () => {
        const user = userEvent.setup();
        const onChange = vi.fn();
        await renderAssets('de', onChange);
        await openMenuWithKeyboard(0, user);

        await user.keyboard('{End}');
        expect(document.activeElement).toBe(menuItems()[2]);
        await user.keyboard('{Enter}');
        await waitUntil(() => openMenu() === null);

        expect(onChange).toHaveBeenCalledOnce();
        expect(onChange).toHaveBeenCalledWith({ assetIds: ['2'], featuredAssetId: '2' });
    });
});
