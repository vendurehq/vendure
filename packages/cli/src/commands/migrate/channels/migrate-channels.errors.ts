import { defineError } from '@vendure/common/lib/command';

export const previewFailed = defineError<{ message: string }>({
    code: 'migrate.channels-preview-failed',
    exit: 1,
    message: ({ message }) => `Previewing the Channel data migration failed: ${message}`,
});
