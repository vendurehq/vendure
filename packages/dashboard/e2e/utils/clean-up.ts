type Step = () => Promise<unknown>;

/** Runs every step, also after one that fails, then throws what failed. */
export async function attemptAll(steps: Step[]): Promise<void> {
    const errors: Error[] = [];
    for (const step of steps) {
        try {
            await step();
        } catch (error) {
            errors.push(error as Error);
        }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new Error(errors.map(e => e.message).join('\n'));
}

/** Cleans up only when `run` fails. An error of the clean-up is logged: it must not hide the cause. */
export async function cleanUpOnFailure<T>(run: () => Promise<T>, cleanUp: Step): Promise<T> {
    try {
        return await run();
    } catch (error) {
        await cleanUp().catch(e => console.error('The clean-up after a failure failed too:', e));
        throw error;
    }
}

/** Cleans up after `run`. When both fail, the error of `run` is thrown. */
export async function withCleanUp<T>(run: () => Promise<T>, cleanUp: Step): Promise<T> {
    const result = await cleanUpOnFailure(run, cleanUp);
    await cleanUp();
    return result;
}
