import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * What a codemod tells the caller while it runs. `vendure codemod` passes the command context's
 * notices and progress, so the messages reach a person, `--json` and the Developer MCP alike.
 */
export interface CodemodReporter {
    info: (message: string) => void;
    warn: (message: string) => void;
    progress: (message: string) => void;
}

const reporters = new AsyncLocalStorage<CodemodReporter>();

/** Runs a codemod with the reporter that {@link report} passes its messages to. */
export function runWithReporter<T>(reporter: CodemodReporter, fn: () => Promise<T>): Promise<T> {
    return reporters.run(reporter, fn);
}

/**
 * Reports to the reporter of the codemod run in progress. The transforms call it from deep inside a
 * run, so the reporter is not passed through each of them. Outside a run, a message goes nowhere.
 */
export const report: CodemodReporter = {
    info: message => reporters.getStore()?.info(message),
    warn: message => reporters.getStore()?.warn(message),
    progress: message => reporters.getStore()?.progress(message),
};
