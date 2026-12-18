import { globalRegistry } from '../../registry/global-registry.js';
import { DashboardLoginExtensions, RegisteredLoginExtensions } from '../types/login.js';

let registrationCount = 0;

export function registerLoginExtensions(loginExtensions?: DashboardLoginExtensions) {
    if (!loginExtensions) {
        return;
    }

    const registryKey = 'loginExtensions';

    globalRegistry.set(registryKey, (oldValue: RegisteredLoginExtensions | undefined) => {
        const { logo, beforeForm, afterForm } = loginExtensions;
        const id = `login-extension-${registrationCount++}`;
        return {
            logo: logo ?? oldValue?.logo,
            beforeForm: beforeForm
                ? [...(oldValue?.beforeForm ?? []), { ...beforeForm, id }]
                : (oldValue?.beforeForm ?? []),
            afterForm: afterForm
                ? [...(oldValue?.afterForm ?? []), { ...afterForm, id }]
                : (oldValue?.afterForm ?? []),
        };
    });
}
