import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

import { withInlineEditor } from './inline-editor-script';

function scriptOf(html: string): string {
    const match = /<script>([\s\S]*)<\/script>/.exec(html);
    if (!match) {
        throw new Error('No script in the HTML');
    }
    return match[1];
}

describe('withInlineEditor()', () => {
    it('injects a script that parses as plain JavaScript', () => {
        const html = withInlineEditor('<html><body><p>Hi</p></body></html>', 'https://shop.example');
        // Compiles the script without running it.
        expect(() => new vm.Script(scriptOf(html))).not.toThrow();
        expect(html.indexOf('<script>')).toBeLessThan(html.indexOf('</body>'));
    });

    it('keeps $ patterns in the email as they are', () => {
        const html = withInlineEditor("<body><p>Pay $& now, or $' later</p></body>", 'https://shop.example');
        expect(html).toContain("<p>Pay $& now, or $' later</p>");
    });

    it('cannot end the script early through the origin', () => {
        const html = withInlineEditor('<body></body>', 'https://x</script><script>alert(1)//');
        expect(html.match(/<\/script>/g)).toHaveLength(1);
    });
});
