import { defineError } from '@vendure/common/lib/command';

export const codemodErrors = {
    pathInvalid: defineError<{ path: string; reason: 'missing' | 'not-a-directory' }>({
        code: 'codemod.path-invalid',
        exit: 1,
        message: ({ path, reason }) =>
            reason === 'missing' ? `Path does not exist: ${path}` : `Path is not a directory: ${path}`,
    }),
    failed: defineError<{ transform: string; message: string }>({
        code: 'codemod.failed',
        exit: 1,
        message: ({ transform, message }) => `Codemod "${transform}" failed: ${message}`,
    }),
};
