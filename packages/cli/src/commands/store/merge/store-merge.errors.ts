import { defineError } from '@vendure/common/lib/command';

export const mergeFailed = defineError<{ message: string }>({
    code: 'store.merge-failed',
    exit: 1,
    message: ({ message }) => `Merging the Stores failed, and nothing was written: ${message}`,
});
