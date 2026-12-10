import { AlertEntry } from '@/vdb/hooks/use-alerts.js';
import { ComponentProps } from 'react';

interface AlertItemProps extends ComponentProps<'div'> {
    alert: AlertEntry;
}

/**
 * @deprecated Alerts are removed in Vendure 4. It renders nothing.
 */
export function AlertItem(_props: Readonly<AlertItemProps>) {
    return null;
}
