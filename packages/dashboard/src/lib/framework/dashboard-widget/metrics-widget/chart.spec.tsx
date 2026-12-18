import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WidgetContentContext, type WidgetDimensions } from '../base-widget.js';

import { MetricsChart } from './chart.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
const chartData = [
    { name: 'Dec 1', sales: 10 },
    { name: 'Dec 2', sales: 30 },
    { name: 'Dec 3', sales: 20 },
];
const formatValue = (value: any) => String(value);

const resizeObservers = new Set<TestResizeObserver>();

class TestResizeObserver implements ResizeObserver {
    private readonly targets = new Set<Element>();

    constructor(private readonly callback: ResizeObserverCallback) {
        resizeObservers.add(this);
    }

    observe(target: Element) {
        this.targets.add(target);
    }

    unobserve(target: Element) {
        this.targets.delete(target);
    }

    disconnect() {
        resizeObservers.delete(this);
    }

    notify() {
        const entries = Array.from(
            this.targets,
            target => ({ target, contentRect: target.getBoundingClientRect() }) as ResizeObserverEntry,
        );
        if (entries.length) {
            this.callback(entries, this);
        }
    }
}

// OSS-1814: the chart mounted before its widget had a size, so Recharts logged
// "The width(0) and height(0) of chart should be greater than 0"
describe('MetricsChart', () => {
    let container: HTMLDivElement;
    let root: Root;

    const chart = () => container.querySelector('[data-slot="chart"]');
    const surface = () => container.querySelector('svg.recharts-surface');

    async function render(dimensions: WidgetDimensions, data = chartData) {
        await act(async () =>
            root.render(
                <StrictMode>
                    <I18nProvider i18n={i18n}>
                        <WidgetContentContext.Provider value={dimensions}>
                            <MetricsChart
                                chartData={data}
                                formatValue={formatValue}
                                dataLabel="Order Count"
                            />
                        </WidgetContentContext.Provider>
                    </I18nProvider>
                </StrictMode>,
            ),
        );
        // A browser reports the new size of the chart after layout
        await act(async () => resizeObservers.forEach(observer => observer.notify()));
    }

    function expectChartOfSize({ width, height }: WidgetDimensions) {
        expect(surface()?.getAttribute('width')).toBe(String(width));
        expect(surface()?.getAttribute('height')).toBe(String(height));
    }

    beforeEach(() => {
        vi.stubGlobal('ResizeObserver', TestResizeObserver);
        // jsdom has no layout: an element gets the size that the chart container sets in its style
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            const sized = this.closest<HTMLElement>('[data-slot="chart"]');
            return new DOMRect(
                0,
                0,
                parseFloat(sized?.style.width ?? '') || 0,
                parseFloat(sized?.style.height ?? '') || 0,
            );
        });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        resizeObservers.clear();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('waits for the size of the widget before it draws the chart', async () => {
        await render({ width: 0, height: 0 });
        expect(console.warn).not.toHaveBeenCalled();
        expect(chart()).toBeNull();

        await render({ width: 600, height: 300 });
        expectChartOfSize({ width: 600, height: 300 });
        expect(console.warn).not.toHaveBeenCalled();
        expect(console.error).not.toHaveBeenCalled();
    });

    it.each([
        { width: 0, height: 300 },
        { width: 600, height: 0 },
        // The widget subtracts its padding, so a collapsed widget reports a negative size
        { width: -36, height: 300 },
        { width: 600, height: -18 },
    ])('draws no chart at $width × $height', async dimensions => {
        await render(dimensions);

        expect(chart()).toBeNull();
        expect(console.warn).not.toHaveBeenCalled();
    });

    it('draws the chart again after the widget shrank to nothing', async () => {
        await render({ width: 600, height: 300 });
        expectChartOfSize({ width: 600, height: 300 });

        await render({ width: 0, height: 0 });
        expect(console.warn).not.toHaveBeenCalled();
        expect(chart()).toBeNull();

        await render({ width: 320, height: 200 });
        expectChartOfSize({ width: 320, height: 200 });
        expect(console.warn).not.toHaveBeenCalled();
        expect(console.error).not.toHaveBeenCalled();
    });

    it('follows a resize and keeps the axes without data', async () => {
        await render({ width: 600, height: 300 });
        await render({ width: 500, height: 250 });
        expectChartOfSize({ width: 500, height: 250 });

        await render({ width: 500, height: 250 }, []);
        expectChartOfSize({ width: 500, height: 250 });
        expect(console.warn).not.toHaveBeenCalled();
        expect(console.error).not.toHaveBeenCalled();
    });
});
