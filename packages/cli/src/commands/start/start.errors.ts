import { defineError } from '@vendure/common/lib/command';

export const startErrors = {
    startFailed: defineError<{ message: string }>({
        code: 'start.start-failed',
        exit: 1,
        message: ({ message }) => message,
    }),
};
