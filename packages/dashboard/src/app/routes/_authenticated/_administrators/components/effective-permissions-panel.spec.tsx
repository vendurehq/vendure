import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { describe, expect, it, vi } from 'vitest';

import { EffectivePermissionsAssignment, EffectivePermissionsPanel } from './effective-permissions-panel.js';
import { renderWithProviders } from './permissions-spec-setup.js';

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

function renderPanel(assignments: EffectivePermissionsAssignment[], channelId?: string) {
    const container = renderWithProviders(
        <EffectivePermissionsPanel assignments={assignments} channelId={channelId} />,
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
