import { describe, expect, it, vi } from 'vitest';

import { requireProjectCore } from '../../../shared/project-core.js';

import { openProjectCore } from './superadmin-restore.project.js';
import { warnWithoutNativeAdminLogin } from './superadmin-restore.run.js';

vi.mock('../../../shared/project-core.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../shared/project-core.js')>()),
    requireProjectCore: vi.fn(),
}));

const ctx = { cwd: '/project' };

describe('openProjectCore()', () => {
    it('refuses a core whose AdministratorService cannot restore SuperAdmin access', () => {
        vi.mocked(requireProjectCore).mockReturnValueOnce({
            VENDURE_VERSION: '3.5.0',
            AdministratorService: class {},
        } as any);

        expect(openProjectCore(ctx)).toEqual({
            vendureResult: 'error',
            code: 'superadmin.core-unsupported',
            details: { version: '3.5.0' },
        });
    });

    it('returns a core that can restore SuperAdmin access', () => {
        const core = {
            AdministratorService: class {
                restoreSuperAdminAccess() {
                    return undefined;
                }
            },
        };
        vi.mocked(requireProjectCore).mockReturnValueOnce(core as any);

        expect(openProjectCore(ctx)).toBe(core);
    });
});

describe('warnWithoutNativeAdminLogin()', () => {
    function check(strategyNames: string[]) {
        const ConfigService = class {};
        const core = { ConfigService, NATIVE_AUTH_STRATEGY_NAME: 'native' };
        const app = {
            get: () => ({
                authOptions: { adminAuthenticationStrategy: strategyNames.map(name => ({ name })) },
            }),
        };
        const notice = vi.fn();
        warnWithoutNativeAdminLogin(app as any, core as any, { notice } as any);
        return notice;
    }

    it('warns when the Admin API has no native authentication strategy', () => {
        const notice = check(['keycloak']);

        expect(notice).toHaveBeenCalledWith('warning', expect.stringContaining('cannot be used to log in'));
    });

    it('says nothing when the Admin API has the native authentication strategy', () => {
        expect(check(['keycloak', 'native'])).not.toHaveBeenCalled();
    });
});
