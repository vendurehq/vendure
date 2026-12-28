interface TtyLike {
    isTTY?: boolean;
}

interface NonInteractiveEnvironmentOptions {
    stdin?: TtyLike;
    stdout?: TtyLike;
    env?: NodeJS.ProcessEnv;
}

/**
 * Since the AST manipulation is blocking, prompts will not get a
 * chance to be displayed unless we give a small async pause.
 */
export async function pauseForPromptDisplay() {
    await new Promise(resolve => setTimeout(resolve, 100));
}

export function isTruthyEnvVar(value: string | undefined): boolean {
    if (value == null) {
        return false;
    }
    return !['', '0', 'false'].includes(value.trim().toLowerCase());
}

export function isNonInteractiveEnvironment(options: NonInteractiveEnvironmentOptions = {}): boolean {
    const stdin = options.stdin ?? process.stdin;
    const stdout = options.stdout ?? process.stdout;
    const env = options.env ?? process.env;

    return (
        isTruthyEnvVar(env.CI) ||
        isTruthyEnvVar(env.VENDURE_CLI_NON_INTERACTIVE) ||
        stdin.isTTY !== true ||
        stdout.isTTY !== true
    );
}
