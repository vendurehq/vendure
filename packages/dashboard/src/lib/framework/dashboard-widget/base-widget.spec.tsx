import { describe, expect, it } from 'vitest';

import { expectInOneScrollRow, setupSpecRoot } from '../../../testing/scroll-row.js';

import { DashboardBaseWidget } from './base-widget.js';

describe('DashboardBaseWidget', () => {
    const spec = setupSpecRoot();

    function render(actions?: React.ReactNode) {
        spec.render(
            <DashboardBaseWidget id="sales" title="Sales" actions={actions}>
                <p>Content</p>
            </DashboardBaseWidget>,
        );
    }

    it('puts the actions in one row that scrolls sideways', () => {
        render(
            <>
                <button type="button">Day</button>
                <button type="button">Week</button>
            </>,
        );

        const buttons = [...spec.container().querySelectorAll('[data-slot="card-action"] button')];
        expect(buttons.map(button => button.textContent)).toEqual(['Day', 'Week']);
        expectInOneScrollRow(buttons);
    });

    it('renders no action row without actions', () => {
        render();

        expect(spec.container().querySelector('[data-slot="card-action"]')).toBeNull();
        expect(spec.container().textContent).toContain('Content');
    });
});
