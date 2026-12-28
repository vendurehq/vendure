import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PresetDescription } from './presets.js';
import { promptForMissing } from './prompts.js';
import { testExtension } from './test-extension.js';

const answers = vi.hoisted(() => ({ queue: [] as unknown[], messages: [] as string[] }));

// Each prompt returns the next queued answer and records its message.
vi.mock('@clack/prompts', () => {
    const next = ({ message }: { message: string }) => {
        answers.messages.push(message);
        return Promise.resolve(answers.queue.shift());
    };
    return {
        select: next,
        text: next,
        multiselect: next,
        confirm: next,
        isCancel: () => false,
        cancel: vi.fn(),
    };
});

const presets: PresetDescription[] = [
    { name: 'uk', description: 'UK', options: {} },
    {
        name: 'single-country',
        description: 'One country',
        options: {
            country: { description: 'The country code', required: true },
            currency: { description: 'The currency code', required: true },
        },
    },
];

beforeEach(() => {
    answers.queue = [];
    answers.messages = [];
});

describe('promptForMissing()', () => {
    it('asks for the required options of the chosen preset', async () => {
        answers.queue = ['none', 'single-country', ' NZ ', 'NZD', ['claude']];
        const result = await promptForMissing('shop', {}, presets);
        expect(result).toEqual({
            projectDirectory: 'shop',
            flags: {
                storefront: 'none',
                preset: 'single-country',
                country: 'NZ',
                currency: 'NZD',
                agents: 'claude',
            },
            answers: {},
        });
        expect(answers.messages.slice(2, 4)).toEqual(['The country code', 'The currency code']);
    });

    it('asks the questions of an extension in place of the preset, and not those --set answered', async () => {
        answers.queue = ['nextjs', ['red', 'blue'], true, 'Hello', []];
        const result = await promptForMissing('shop', {}, presets, {
            extension: testExtension,
            answers: { kind: 'large' },
        });
        expect(result.flags).toEqual({ storefront: 'nextjs', agents: 'none' });
        expect(result.answers).toEqual({
            kind: 'large',
            colours: ['red', 'blue'],
            greet: true,
            greeting: 'Hello',
        });
        expect(answers.messages.slice(1, 4)).toEqual([
            'Which colours?',
            'Add a greeting?',
            'Which greeting?',
        ]);
    });

    it('lets a question depend on the earlier answers', async () => {
        answers.queue = ['none', 'small', false, []];
        const result = await promptForMissing('shop', {}, presets, { extension: testExtension });
        expect(result.answers).toEqual({ kind: 'small', greet: false });
    });

    it('turns the "None" preset answer into no preset', async () => {
        answers.queue = ['none', '', []];
        const result = await promptForMissing('shop', {}, presets);
        expect(result.flags.preset).toBeUndefined();
    });

    it('asks only for what the flags left out, including the directory', async () => {
        answers.queue = [' my-shop '];
        const result = await promptForMissing(
            undefined,
            { storefront: 'none', preset: 'uk', agents: 'none' },
            presets,
        );
        expect(result.projectDirectory).toBe('my-shop');
        expect(answers.messages).toEqual(['Where should the project be created?']);
    });
});
