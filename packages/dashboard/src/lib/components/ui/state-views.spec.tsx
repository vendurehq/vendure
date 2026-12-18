import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { FormatProvider } from '@vendure-io/ui/components/molecules/format-provider';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LoadingState } from './state-views.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

let container: HTMLDivElement;
let root: Root;

function render(node: React.ReactNode) {
    act(() => {
        root.render(<I18nProvider i18n={i18n}>{node}</I18nProvider>);
    });
    return container.querySelector('[data-slot="loading-state"]') as HTMLElement;
}

// The text a screen reader reads in the live region: every text node outside aria-hidden parts
function spokenText(element: Element): string[] {
    const texts: string[] = [];
    const walk = (node: Node) => {
        if (node instanceof Element && node.getAttribute('aria-hidden') === 'true') return;
        if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
            texts.push(node.textContent.trim());
        }
        node.childNodes.forEach(walk);
    };
    walk(element);
    return texts;
}

// OSS-1737 — a LoadingState with a visible label is read once
describe('LoadingState', () => {
    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
    });

    it('reads the default text when there is no visible label', () => {
        const output = render(<LoadingState />);
        expect(spokenText(output)).toEqual(['Loading…']);
    });

    it('uses the translated default from the Dashboard format provider', () => {
        const output = render(
            <FormatProvider messages={{ loadingState: { loading: 'Wird geladen…' } }}>
                <LoadingState />
            </FormatProvider>,
        );
        expect(spokenText(output)).toEqual(['Wird geladen…']);
    });

    it('reads only the visible label when there is one', () => {
        const output = render(<LoadingState variant="spinner" label="Loading addresses..." />);
        expect(spokenText(output)).toEqual(['Loading addresses...']);
    });

    it('reads the visible label of a skeleton once', () => {
        const output = render(<LoadingState label="Loading addresses..." />);
        expect(spokenText(output)).toEqual(['Loading addresses...']);
    });

    it('keeps an explicit hidden text next to the visible label', () => {
        const output = render(
            <LoadingState variant="spinner" label="Please wait" loadingLabel="Loading orders" />,
        );
        expect(spokenText(output)).toEqual(['Loading orders', 'Please wait']);
    });
});
