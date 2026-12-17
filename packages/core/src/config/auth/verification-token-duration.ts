import ms, { type StringValue } from 'ms';

/**
 * Converts the `verificationTokenDuration` auth option, which may be a number of milliseconds or a
 * string such as `'7d'`, into milliseconds.
 */
export function getVerificationTokenDurationMs(verificationTokenDuration: string | number): number {
    return typeof verificationTokenDuration === 'string'
        ? ms(verificationTokenDuration as StringValue)
        : verificationTokenDuration;
}
