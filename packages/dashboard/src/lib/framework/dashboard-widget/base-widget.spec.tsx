import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DashboardBaseWidget } from './base-widget.js';

describe('DashboardBaseWidget', () => {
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

    function render(actions?: React.ReactNode) {
        act(() => {
            root.render(
                <I18nProvider i18n={setupI18n({ locale: 'en', messages: { en: {} } })}>
                    <DashboardBaseWidget id="sales" title="Sales" actions={actions}>
                        <p>Content</p>
                    </DashboardBaseWidget>
                </I18nProvider>,
            );
        });
    }

    it('puts the actions in one row that scrolls sideways', () => {
        render(
            <>
                <button type="button">Day</button>
                <button type="button">Week</button>
            </>,
        );

        const viewport = container.querySelector(
            '[data-slot="card-action"] [data-slot="scroll-row-viewport"]',
        );
        expect(viewport?.closest('[data-scroll-row]')).toBeInstanceOf(HTMLElement);
        expect([...(viewport?.querySelectorAll('button') ?? [])].map(button => button.textContent)).toEqual([
            'Day',
            'Week',
        ]);
    });

    it('renders no action row without actions', () => {
        render();

        expect(container.querySelector('[data-slot="card-action"]')).toBeNull();
        expect(container.textContent).toContain('Content');
    });
});
