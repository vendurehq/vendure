import type { CreateExtension } from './create-extension.js';
import { CreateError } from './errors.js';

const KINDS = ['small', 'large'];

/** A small implementation for the specs. The build leaves it out, because nothing else imports it. */
export const testExtension: CreateExtension = {
    parseAnswers({ kind, colours, ...unknown }) {
        const [name] = Object.keys(unknown);
        if (name) {
            throw new CreateError('example.answer-unknown', `There is no question "${name}".`);
        }
        if (kind !== undefined && !KINDS.includes(kind)) {
            throw new CreateError('example.kind-unknown', `Unknown kind "${kind}".`);
        }
        return { ...(kind && { kind }), ...(colours && { colours: colours.split(',') }) };
    },
    nextQuestion(answers, { storefront }) {
        const choices = (values: string[]) => values.map(value => ({ value, label: value }));
        if (answers.kind === undefined) {
            return { name: 'kind', type: 'select', message: 'Which kind?', choices: choices(KINDS) };
        }
        if (storefront && answers.colours === undefined) {
            return {
                name: 'colours',
                type: 'multiselect',
                message: 'Which colours?',
                choices: choices(['red', 'blue']),
            };
        }
        if (answers.greet === undefined) {
            return { name: 'greet', type: 'confirm', message: 'Add a greeting?' };
        }
        if (answers.greet && answers.greeting === undefined) {
            return { name: 'greeting', type: 'text', message: 'Which greeting?' };
        }
    },
    list: () => ({ kind: KINDS }),
    generate({ options: { answers }, createVersion }) {
        if (answers.kind === undefined) {
            throw new CreateError('example.kind-missing', 'The kind is missing.', 'Add --set kind=small.');
        }
        return {
            files: { 'src/generated-plugins.ts': `// ${[answers.colours ?? []].flat().join(', ')}\n` },
            dependencies: { '@example/plugin': createVersion },
            devDependencies: { '@example/seed': '1.0.0' },
            seed: {
                regions: [{ preset: 'uk', options: {} }],
                structure: {
                    name: 'example',
                    source: { type: 'package', package: '@example/seed', version: '1.0.0' },
                    answers,
                },
                sampleData: null,
            },
            message: `Made a ${String(answers.kind)} project.`,
            next: ['npx example check'],
        };
    },
};
