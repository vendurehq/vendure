import { composeStories } from '@storybook/react-vite';
import { describe, expect, it } from 'vitest';

import {
    type Args,
    container,
    controls,
    enterText,
    type Example,
    open,
    reset,
    returnArgs,
    setControls,
    setupFieldStoryTests,
} from '../../../../.storybook/field-story-test.js';

import * as affixedInputStories from './affixed-input.stories.js';

const { Playground, WithIconPrefix, WithSuffix, Disabled, NumberWithSteps } =
    composeStories(affixedInputStories);

setupFieldStoryTests();

const input = () => container.querySelector('input') as HTMLInputElement;
const enter = (text: string) => enterText(input(), text);

// OSS-1951: the story args replaced each edit with the initial value
describe('AffixedInput Playground', () => {
    it.each([
        ['text', ['100.005', '100.50', '1,000.00', ' 5 ', '0', '', '007']],
        ['number', ['100.005', '100.50', '0', '0.00', '', '-1.10']],
    ])('sends the exact text to Controls with type %s', async (type, texts) => {
        await open(Playground);
        await setControls({ type });
        expect(input()).toMatchObject({ type, value: '100.00' });

        for (const value of texts) {
            await enter(value);
            expect(input().value).toBe(value);
            expect(controls).toEqual({ ...Playground.args, type, value });
            await returnArgs();
            expect(input().value).toBe(value);
            expect(container.textContent).toBe('$USD');
        }
    });

    it('keeps an edit when other controls change', async () => {
        await open(Playground);
        await enter('57.10');
        await returnArgs();

        await setControls({ prefix: '€', suffix: 'EUR', disabled: true });
        expect(container.textContent).toBe('€EUR');
        expect(input()).toMatchObject({ value: '57.10', disabled: true });

        await setControls({ prefix: '', suffix: '', disabled: false });
        expect(container.textContent).toBe('');
        expect(input()).toMatchObject({ value: '57.10', disabled: false });

        await setControls({ type: 'number' });
        expect(input()).toMatchObject({ value: '57.10', type: 'number' });

        await enter('');
        await returnArgs();
        await setControls({ placeholder: 'Sample placeholder' });
        expect(input()).toMatchObject({ value: '', placeholder: 'Sample placeholder' });
        expect(controls.value).toBe('');
    });

    it('follows the value in Controls, and full and partial Reset', async () => {
        await open(Playground);
        await enter('57.10');
        await returnArgs();
        await setControls({ value: '0' });
        expect(input().value).toBe('0');

        await enter('58.20');
        await setControls({ prefix: '€', disabled: true });
        await reset(['prefix', 'disabled']);
        expect(container.textContent).toBe('$USD');
        expect(input()).toMatchObject({ value: '58.20', disabled: false });

        await setControls({ suffix: 'EUR' });
        await reset(['value']);
        expect(container.textContent).toBe('$EUR');
        expect(input().value).toBe('100.00');

        await enter('59.30');
        await reset();
        expect(container.textContent).toBe('$USD');
        expect(input().value).toBe('100.00');
        expect(controls).toEqual(Playground.args);

        await enter('60.40');
        expect(input().value).toBe('60.40');
        expect(controls.value).toBe('60.40');
    });

    it('keeps quick typing when Storybook renders older args', async () => {
        await open(Playground);
        const rendered: Args[] = [];
        for (const value of ['1', '1.', '1.5', '1.50']) {
            await enter(value);
            rendered.push(controls);
        }
        for (const args of rendered) {
            await returnArgs(args);
            expect(input().value).toBe('1.50');
        }
        expect(controls.value).toBe('1.50');
    });
});

describe('Other AffixedInput examples', () => {
    it.each([
        ['WithIconPrefix', WithIconPrefix, '', { placeholder: 'Enter email' }, 'sample@example.com'],
        ['WithSuffix', WithSuffix, '%', { type: 'number', placeholder: 'Enter percentage' }, '12.50'],
        [
            'NumberWithSteps',
            NumberWithSteps,
            'kg',
            { type: 'number', step: '0.1', min: '0', max: '100' },
            '0.10',
        ],
    ])('%s can be edited and cleared', async (_name, example: Example, affixes, attributes, text) => {
        await open(example);
        expect(input()).toMatchObject({ ...attributes, value: '', disabled: false });
        for (const value of [text, '0', '']) {
            await enter(value);
            await returnArgs();
            expect(input().value).toBe(value);
        }
        expect(container.textContent).toBe(affixes);
    });

    it('WithIconPrefix shows an icon', async () => {
        await open(WithIconPrefix);
        expect(container.querySelectorAll('svg')).toHaveLength(1);
    });

    it('Disabled stays disabled between its prefix and suffix', async () => {
        await open(Disabled);
        expect(input()).toMatchObject({ value: '', disabled: true });
        expect(container.textContent).toBe('https://.com');
    });
});
