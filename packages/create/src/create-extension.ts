import type { CreateRecordSeed, SeedAnswers } from '@vendure/common/lib/create-record';

import type { CreateOptions } from './types.js';

/**
 * The contract of create's build-time extension point. An implementation adds questions, files and
 * dependencies to the project. It is compiled into create: `src/extension/index.ts` exports it, and
 * nothing is looked up or loaded when create runs. This build has no implementation.
 *
 * Throw a `CreateError` for a problem the user can fix. Create reports it with its code.
 */
export interface CreateExtension {
    /**
     * Checks the `--set name=value` options and returns them as answers. Called once, before any
     * question, also when there are none. Throws for an unknown name or an invalid value. An answer
     * may still be missing here, because the questions come later.
     */
    parseAnswers(given: Record<string, string>): SeedAnswers;
    /**
     * The next question to ask in a terminal, or `undefined` when there are no more. It is called
     * again after each answer, so a question can depend on the earlier ones. Never called with
     * `--yes` or `--json`.
     */
    nextQuestion?(
        answers: Readonly<SeedAnswers>,
        context: Pick<CreateOptions, 'storefront'>,
    ): ExtensionQuestion | undefined;
    /** What `--list` prints as JSON: the answers that can be given, for scripts and agents. */
    list?(): Record<string, unknown> | Promise<Record<string, unknown>>;
    /**
     * Returns what to add to the project. Called before the first file is written, so a missing
     * answer or an invalid combination reported here leaves nothing behind.
     */
    generate(input: ExtensionInput): ExtensionOutput | Promise<ExtensionOutput>;
}

interface QuestionBase {
    /** The name of the answer, which is also its name in `--set`. */
    name: string;
    message: string;
}

export interface QuestionChoice {
    value: string;
    label: string;
    hint?: string;
}

/** The answer is a string for `select` and `text`, a list for `multiselect`, a boolean for `confirm`. */
export type ExtensionQuestion = QuestionBase &
    (
        | { type: 'select'; choices: QuestionChoice[]; initialValue?: string }
        | { type: 'multiselect'; choices: QuestionChoice[]; initialValues?: string[]; required?: boolean }
        | { type: 'confirm'; initialValue?: boolean }
        | {
              type: 'text';
              placeholder?: string;
              initialValue?: string;
              /** Returns why the value is not valid, or `undefined`. */
              validate?: (value: string) => string | undefined;
          }
    );

export interface ExtensionInput {
    /**
     * Every choice create makes. `options.answers` holds the ones from `--set` and the questions.
     * Any of those may be missing with `--yes` or `--json`.
     */
    options: Readonly<CreateOptions>;
    /** The `@vendure/create` version, which is also the version of the Vendure packages installed. */
    createVersion: string;
    /** The `assets/` directory, which `prepare-extension.cjs` can add files to. */
    assetsDir: string;
}

export interface ExtensionOutput {
    /**
     * The content of each file, by its path relative to the Vendure project, which is `apps/server`
     * in a project with a storefront. A path outside it is refused. A path create writes too, such as `src/generated-plugins.ts`,
     * replaces that file.
     */
    files?: Record<string, string>;
    /** Added to the `package.json` of the Vendure project, before the install. */
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    /** The `seed` of `.vendure/create.json`. Without it, the record holds the `--preset` choice. */
    seed?: CreateRecordSeed;
    /** Shown when create is done, before the next steps. With `--json` it is `message` in the result. */
    message?: string;
    /** Commands for the next steps, placed before the one that starts the server. */
    next?: string[];
}
