import { defineError } from '@vendure/common/lib/command';

export const buildErrors = {
    /** The build could not start a build tool, such as for an invalid tsconfig or a missing compiler. */
    startFailed: defineError<{ message: string }>({
        code: 'build.start-failed',
        exit: 1,
        message: ({ message }) => message,
    }),
    /**
     * `watch` runs until it is stopped. A Developer MCP tool call runs to its result, and one that
     * never ends would hold back every other tool call that changes the project.
     */
    watchNotATool: defineError({
        code: 'build.watch-not-a-tool',
        exit: 1,
        message: () =>
            'vendure build does not watch as a Developer MCP tool, because the call would never return. ' +
            'Build once without watch, or run "vendure build --watch" in a terminal.',
        fix: () => [{ description: 'Build once', path: ['build'], input: { watch: false } }],
    }),
};
