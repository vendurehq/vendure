import { RefreshCw } from 'lucide-react';

/**
 * The icon of a refresh control. While `spinning`, it turns in place like `Spinner`, at 0.7s a turn.
 * Local until the design system can spin another icon (OSS-1663).
 */
export function RefreshIcon({ spinning }: Readonly<{ spinning?: boolean }>) {
    return (
        <RefreshCw
            className={
                // eslint-disable-next-line vendure/design-primitives-syntax -- OSS-1663: Spinner cannot spin another icon yet.
                spinning ? 'animate-spin [animation-duration:700ms] motion-reduce:animate-none' : undefined
            }
        />
    );
}
