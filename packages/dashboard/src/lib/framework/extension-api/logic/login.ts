import { globalRegistry } from '../../registry/global-registry.js';
import { DashboardLoginExtensions, RegisteredLoginExtensions } from '../types/login.js';

export function registerLoginExtensions(loginExtensions?: DashboardLoginExtensions) {
    if (!loginExtensions) {
        return;
    }

    const registryKey = 'loginExtensions';

    globalRegistry.set(registryKey, (oldValue: RegisteredLoginExtensions | undefined) => {
        const { logo, beforeForm, afterForm } = loginExtensions;
        return {
            logo: logo ?? oldValue?.logo,
            beforeForm: beforeForm
                ? [...(oldValue?.beforeForm ?? []), beforeForm]
                : (oldValue?.beforeForm ?? []),
            afterForm: afterForm ? [...(oldValue?.afterForm ?? []), afterForm] : (oldValue?.afterForm ?? []),
        };
    });
}
