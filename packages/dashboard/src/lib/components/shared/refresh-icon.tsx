import { RefreshCw } from 'lucide-react';

/**
 * The icon of a refresh control. While `spinning`, it turns in place with the motion of `Spinner`.
 * Local until the design system can spin another icon (OSS-1663).
 */
export function RefreshIcon({ spinning }: Readonly<{ spinning?: boolean }>) {
    return (
        <RefreshCw
            // eslint-disable-next-line design-primitives/no-restricted-syntax -- OSS-1663: Spinner cannot spin another icon yet.
            className={spinning ? 'animate-spin motion-reduce:animate-none' : undefined}
        />
    );
}
