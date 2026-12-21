import { defineError } from '@vendure/common/lib/command';

export const consoleErrors = {
    projectNotFound: defineError<{
        message: string;
        command: string[];
        candidates: string[];
        /** The rest of the caller's input, which each fix keeps. */
        input?: Record<string, unknown>;
    }>({
        code: 'console.project-not-found',
        exit: 1,
        message: ({ message }) => message,
        fix: ({ command, candidates, input }) =>
            candidates.map(candidate => ({
                description: `Select the Vendure project in ${candidate}`,
                path: command,
                input: { ...input, project: candidate },
            })),
    }),
    linkChanged: defineError<Record<string, never>>({
        code: 'console.link-changed',
        exit: 1,
        message: () =>
            'The Project Link changed since it was confirmed, so nothing was changed. Run the command again.',
    }),
    linkFailed: defineError<{ message: string }>({
        code: 'console.link-failed',
        exit: 1,
        message: ({ message }) => message,
    }),
    unlinkFailed: defineError<{ message: string }>({
        code: 'console.unlink-failed',
        exit: 1,
        message: ({ message }) => message,
    }),
    manifestInvalid: defineError<{ manifestPath: string; reason: string; project?: string }>({
        code: 'console.manifest-invalid',
        exit: 1,
        message: ({ manifestPath, reason }) => `Invalid Project Link Manifest at ${manifestPath}: ${reason}`,
        fix: ({ project }) => [
            {
                description: 'Remove the manifest, then link the project again',
                path: ['console', 'unlink'],
                input: project ? { project } : {},
            },
        ],
    }),
    statusFailed: defineError<{ message: string }>({
        code: 'console.status-failed',
        exit: 1,
        message: ({ message }) => message,
    }),
};

/**
 * The codes of the steps only a person can take in Vendure Console, which `vendure console link`
 * returns as `person` needs. A caller, or a CLI plugin extending the link, matches on these.
 */
export const consolePersonSteps = {
    /** The login has no Customer Account. */
    noAccount: 'console.no-account',
    /** The Customer Account has no active Project. */
    noActiveProject: 'console.no-active-project',
} as const;
