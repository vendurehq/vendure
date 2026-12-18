import { type Messages, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { fireEvent, getByRole } from '@testing-library/dom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { PriceEditorSearchBox } from './price-editor-search-box.js';

const catalogs = import.meta.glob<{ messages: Messages }>('/src/i18n/locales/en.po', { eager: true });

/** Renders the box with a URL term, and returns how to type, press Enter and change that term. */
function renderBox(initial?: string) {
    const i18n = setupI18n({ locale: 'en', messages: { en: catalogs['/src/i18n/locales/en.po'].messages } });
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    onTestFinished(() => {
        act(() => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });
    const onChange = vi.fn();
    const setUrl = (value: string | undefined) =>
        act(() => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <PriceEditorSearchBox value={value} onChange={onChange} />
                </I18nProvider>,
            );
        });
    setUrl(initial);
    const input = () => getByRole<HTMLInputElement>(container, 'searchbox');
    const type = (text: string) => act(() => void fireEvent.change(input(), { target: { value: text } }));
    const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
    const enter = () => act(() => void fireEvent.keyDown(input(), { key: 'Enter' }));
    return { input, type, wait, enter, setUrl, onChange };
}

describe('PriceEditorSearchBox', () => {
    it('sends the term a moment after the last key, or at once on Enter', () => {
        const box = renderBox();
        box.type('ja');
        box.wait(299);
        expect(box.onChange).not.toHaveBeenCalled();
        box.wait(1);
        expect(box.onChange).toHaveBeenLastCalledWith('ja');

        box.setUrl('ja');
        box.type('jacket');
        box.enter();
        box.wait(0);
        expect(box.onChange).toHaveBeenLastCalledWith('jacket');
        expect(box.onChange).toHaveBeenCalledTimes(2);
    });

    // OSS-2003 — a key pressed while the URL caught up with the previous term was lost
    it('keeps the text typed while the URL catches up with the term it sent', () => {
        const box = renderBox();
        box.type('ja');
        box.wait(300);
        expect(box.onChange).toHaveBeenLastCalledWith('ja');

        box.type('jac');
        box.setUrl('ja');
        expect(box.input().value).toBe('jac');
        box.wait(300);
        expect(box.onChange).toHaveBeenLastCalledWith('jac');
    });

    it('takes a term set from elsewhere, and drops the term still waiting to be sent', () => {
        const box = renderBox('jacket');
        box.type('jacket blue');
        box.setUrl('laptop');
        expect(box.input().value).toBe('laptop');
        box.wait(300);
        expect(box.onChange).not.toHaveBeenCalled();
    });

    it('sends nothing on Enter when the term is already in the URL', () => {
        const box = renderBox('jacket');
        box.enter();
        box.wait(0);
        expect(box.onChange).not.toHaveBeenCalled();

        box.type('');
        box.wait(300);
        expect(box.onChange).toHaveBeenLastCalledWith(undefined);
    });
});
