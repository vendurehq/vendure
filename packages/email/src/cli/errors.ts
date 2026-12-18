import { defineError } from '@vendure/common/lib/command';

/** Exit code when the dev API cannot be reached, so a script can tell it from an email that failed. */
const EXIT_UNREACHABLE = 2;

export const emailCliErrors = {
    unreachable: defineError<{ url: string; reason: string }>({
        code: 'email.unreachable',
        exit: EXIT_UNREACHABLE,
        message: ({ url, reason }) =>
            `Could not reach the EmailPlugin dev API at ${url} (${reason}). Is the Vendure server ` +
            'running, with the EmailPlugin in devMode? Use --url to point at its dev mailbox route.',
    }),
    notDevApi: defineError<{ url: string; status: number }>({
        code: 'email.not-dev-api',
        exit: EXIT_UNREACHABLE,
        message: ({ url, status }) =>
            `${url} is not the EmailPlugin dev API (HTTP ${status}). Is the EmailPlugin running in ` +
            'devMode, and is --url the dev mailbox route?',
    }),
    failed: defineError<{ stage: string; error: string; stack?: string }>({
        code: 'email.failed',
        exit: 1,
        message: ({ stage, error }) => `Failed at stage "${stage}": ${error}`,
    }),
    notArrived: defineError<{ seconds: number }>({
        code: 'email.not-arrived',
        exit: 1,
        message: ({ seconds }) =>
            `No matching email arrived within ${seconds}s. Is a Vendure worker running, and did the ` +
            'action send an email?',
    }),
    ejectFailed: defineError<{ error: string }>({
        code: 'email.eject-failed',
        exit: 1,
        message: ({ error }) => error,
    }),
};
