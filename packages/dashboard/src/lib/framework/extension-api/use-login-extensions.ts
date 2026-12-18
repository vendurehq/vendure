import { useEffect, useState } from 'react';

import { globalRegistry } from '../registry/global-registry.js';

import { onExtensionSourceChange } from './define-dashboard-extension.js';
import { RegisteredLoginExtensions } from './types/login.js';

function getLoginExtensions(): RegisteredLoginExtensions {
    return globalRegistry.get('loginExtensions') ?? { beforeForm: [], afterForm: [] };
}

export function useLoginExtensions(): RegisteredLoginExtensions {
    const [extensions, setExtensions] = useState<RegisteredLoginExtensions>(getLoginExtensions);

    useEffect(() => {
        const updateExtensions = () => {
            setExtensions(getLoginExtensions());
        };

        // Subscribe to extension changes
        onExtensionSourceChange(updateExtensions);

        // Update immediately in case extensions were registered before this hook was called
        updateExtensions();
    }, []);

    return extensions;
}
