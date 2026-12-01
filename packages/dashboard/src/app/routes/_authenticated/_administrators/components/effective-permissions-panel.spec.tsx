import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EffectivePermissionsAssignment, EffectivePermissionsPanel } from './effective-permissions-panel.js';

vi.mock('@/vdb/hooks/use-channel.js', () => ({
    useChannel: () => ({
        channels: [
            { id: '1', code: DEFAULT_CHANNEL_CODE },
            { id: '2', code: 'uk-store' },
        ],
        activeChannel: { id: '1' },
    }),
}));
vi.mock('@/vdb/hooks/use-roles.js', () => ({
    useRoles: () => ({
        roles: [
            { id: 'super', permissions: ['Authenticated', 'SuperAdmin'] },
            { id: 'orders', permissions: ['Authenticated', 'ReadOrder'] },
        ],
    }),
}));
vi.mock('@/vdb/components/shared/multi-select.js', () => ({
    MultiSelect: ({ items }: { items: Array<{ label: string }> }) => (
        <output data-testid="channels">{items.map(item => item.label).join(',')}</output>
    ),
}));
vi.mock('./role-permissions-display.js', () => ({
    RolePermissionsDisplay: ({ value }: { value: string[] }) => (
        <output data-testid="roles">{value.join(',')}</output>
    ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

function renderPanel(assignments: EffectivePermissionsAssignment[], channelId?: string) {
    act(() =>
        root.render(
            <I18nProvider i18n={i18n}>
                <EffectivePermissionsPanel assignments={assignments} channelId={channelId} />
            </I18nProvider>,
        ),
    );
    const text = (id: string) => container.querySelector(`[data-testid="${id}"]`)?.textContent;
    return { channels: text('channels'), roles: text('roles') };
}

// OSS-1804 — the SuperAdmin Role is stored on the default Channel and applies on every Channel.
describe('EffectivePermissionsPanel', () => {
    it('offers every Channel to a SuperAdmin and counts the Role there', () => {
        expect(renderPanel([{ roleId: 'super', channelId: '1' }], '2')).toEqual({
            channels: 'Default channel,uk-store',
            roles: 'super',
        });
    });

    it('adds the SuperAdmin Role to the Roles assigned on another Channel', () => {
        const assignments = [
            { roleId: 'super', channelId: '1' },
            { roleId: 'orders', channelId: '2' },
        ];

        expect(renderPanel(assignments, '2').roles).toBe('super,orders');
    });

    it('keeps another Role on its own Channel', () => {
        expect(renderPanel([{ roleId: 'orders', channelId: '2' }])).toEqual({
            channels: 'uk-store',
            roles: 'orders',
        });
    });
});
