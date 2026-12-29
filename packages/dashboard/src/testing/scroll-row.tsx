import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, vi } from 'vitest';

/**
 * Gives each test of the calling `describe` a fresh React root with an English i18n provider.
 * ResizeObserver is stubbed, because jsdom has none and a scroll row measures its viewport.
 */
export function setupSpecRoot() {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.stubGlobal(
            'ResizeObserver',
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        );
        container = document.body.appendChild(document.createElement('div'));
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    });

    return {
        container: () => container,
        render(node: ReactNode) {
            act(() => {
                root.render(
                    <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                        {node}
                    </I18nProvider>,
                );
            });
        },
    };
}

/** Checks that the elements sit in one viewport of a design-system scroll row. */
export function expectInOneScrollRow(elements: Element[]) {
    expect(elements.length).toBeGreaterThan(0);
    const viewport = elements[0].closest('[data-slot="scroll-row-viewport"]');
    expect(viewport?.closest('[data-scroll-row]')).toBeInstanceOf(HTMLElement);
    expect(elements.every(element => viewport?.contains(element))).toBe(true);
}
