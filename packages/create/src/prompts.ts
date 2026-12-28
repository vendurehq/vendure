import { confirm, isCancel, multiselect, select, text } from '@clack/prompts';
import type { SeedAnswers, SeedAnswerValue } from '@vendure/common/lib/create-record';

import type { CreateExtension, ExtensionQuestion } from './create-extension.js';
import { CreateError } from './errors.js';
import { parseStorefront, PRESET_OPTION_FLAGS, RawCreateFlags } from './options.js';
import { PresetDescription } from './presets.js';
import { STOREFRONT_STARTERS } from './storefront-starters.js';
import { AGENT_CLIENT_LABELS, AGENT_CLIENTS } from './types.js';

function answer<T>(value: T | symbol): T {
    if (isCancel(value)) {
        throw new CreateError('create.cancelled', 'Setup cancelled.');
    }
    return value;
}

function ask(question: ExtensionQuestion): Promise<SeedAnswerValue | symbol> {
    const { message } = question;
    switch (question.type) {
        case 'select':
            return select({ message, options: question.choices, initialValue: question.initialValue });
        case 'multiselect':
            return multiselect({
                message,
                options: question.choices,
                initialValues: question.initialValues,
                required: question.required ?? false,
            });
        case 'confirm':
            return confirm({ message, initialValue: question.initialValue });
        case 'text': {
            const { placeholder, initialValue, validate } = question;
            return text({ message, placeholder, initialValue, validate: value => validate?.(value ?? '') });
        }
    }
}

/** Asks the questions of the extension that `--set` left open, and returns all the answers. */
async function askExtensionQuestions(
    extension: CreateExtension,
    given: SeedAnswers,
    storefront: string,
): Promise<SeedAnswers> {
    const answers = { ...given };
    const context = { storefront: parseStorefront(storefront) };
    for (;;) {
        const question = extension.nextQuestion?.(answers, context);
        if (!question) {
            return answers;
        }
        if (question.name in answers) {
            throw new Error(`The question "${question.name}" was already answered.`);
        }
        answers[question.name] = answer(await ask(question));
    }
}

/**
 * Asks for every choice that has no flag, and returns the flags with the answers merged in. Each
 * prompt has a flag in the option table, so `--yes` and `--json` never need one.
 *
 * With an extension, its questions take the place of the preset question, because the extension
 * decides what is seeded. `answers` are the ones `--set` gave.
 */
export async function promptForMissing(
    projectDirectory: string | undefined,
    flags: RawCreateFlags,
    presets: readonly PresetDescription[],
    { extension, answers = {} }: { extension?: CreateExtension; answers?: SeedAnswers } = {},
): Promise<{ projectDirectory: string; flags: RawCreateFlags; answers: SeedAnswers }> {
    const result: RawCreateFlags = { ...flags };
    const directory =
        projectDirectory ??
        answer(
            await text({
                message: 'Where should the project be created?',
                placeholder: 'my-shop',
                validate: value => (value?.trim() ? undefined : 'Enter a directory name'),
            }),
        ).trim();

    if (result.storefront === undefined) {
        result.storefront = answer(
            await select({
                message: 'Add a storefront?',
                options: [
                    { label: 'No storefront', value: 'none', hint: 'Vendure server and Dashboard only' },
                    ...STOREFRONT_STARTERS.map(s => ({ label: s.name, value: s.id, hint: s.description })),
                ],
                initialValue: 'none',
            }),
        );
    }

    const allAnswers = extension
        ? await askExtensionQuestions(extension, answers, result.storefront)
        : answers;

    if (result.preset === undefined && !extension && presets.length) {
        const presetName = answer(
            await select({
                message: 'Which base data should the first `vendure dev` seed?',
                options: [
                    { label: 'None', value: '', hint: 'Only the default channel' },
                    ...presets.map(p => ({ label: p.name, value: p.name, hint: p.description })),
                ],
                initialValue: '',
            }),
        );
        result.preset = presetName || undefined;
    }
    const preset = presets.find(p => p.name === result.preset);
    for (const key of PRESET_OPTION_FLAGS) {
        const option = preset?.options[key];
        if (option?.required && result[key] === undefined) {
            result[key] = answer(
                await text({
                    message: option.description,
                    validate: value => (value?.trim() ? undefined : `Enter the ${key}`),
                }),
            ).trim();
        }
    }

    if (result.agents === undefined) {
        const agents = answer(
            await multiselect({
                message: 'Which AI agent clients should the project be set up for?',
                options: AGENT_CLIENTS.map(client => ({ label: AGENT_CLIENT_LABELS[client], value: client })),
                initialValues: [...AGENT_CLIENTS],
                required: false,
            }),
        );
        result.agents = agents.length ? agents.join(',') : 'none';
    }

    return { projectDirectory: directory, flags: result, answers: allAnswers };
}
