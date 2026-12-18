/*
 * Injected into the sandboxed preview iframe (allow-scripts only, so it cannot reach the Dashboard).
 * It makes the marked text of the email editable and talks to the Dashboard over a private
 * MessageChannel: on load it sends one { type: 'connect' } message to the Dashboard's exact origin,
 * with a port attached. Everything else goes over that port, so no message uses a wildcard target
 * and the iframe never listens to window messages.
 *
 * - iframe -> Dashboard: { type: 'focus', slot } and { type: 'input', slot, text }
 * - Dashboard -> iframe: { type: 'insert-variable', name }
 */

export const INLINE_EDITOR_SOURCE = 'vendure-email-editor';

const style = `
[data-email-slot] {
    outline: 1px dashed transparent;
    outline-offset: 3px;
    border-radius: 2px;
    cursor: text;
    transition: outline-color .1s;
}
[data-email-slot]:hover { outline-color: rgba(59, 130, 246, .6); }
[data-email-slot]:focus { outline: 2px solid rgb(59, 130, 246); }
[data-email-slot]:empty::before { content: attr(data-placeholder); color: #a1a1aa; }
[data-email-variable] {
    display: inline-block;
    padding: 0 4px;
    margin: 0 1px;
    border-radius: 4px;
    background: rgba(59, 130, 246, .12);
    color: rgb(29, 78, 216);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: .85em;
    font-weight: 500;
    text-transform: none;
    letter-spacing: 0;
    white-space: nowrap;
}
`;

/*
 * The script, as plain JavaScript in a string. It runs in the iframe as written: shipping a function's
 * `toString()` instead would ship whatever the bundler made of it, such as calls to helpers that
 * only exist in the Dashboard's bundle.
 */
const editorScript = `(function (source, dashboardOrigin) {
    var channel = new MessageChannel();
    var port = channel.port1;
    var post = function (message) {
        port.postMessage(Object.assign({ source: source }, message));
    };
    var slotOf = function (node) {
        var element = node instanceof HTMLElement ? node : node && node.parentElement;
        return element ? element.closest('[data-email-slot]') : null;
    };
    var pill = function (name) {
        var span = document.createElement('span');
        span.dataset.emailVariable = name;
        span.contentEditable = 'false';
        span.textContent = '{{ ' + name + ' }}';
        return span;
    };
    var lastSlot = null;
    var lastRange = null;

    document.addEventListener(
        'click',
        function (event) {
            // Links and buttons in the email must not navigate while editing.
            if (event.target.closest('a')) {
                event.preventDefault();
            }
        },
        true,
    );
    document.addEventListener('selectionchange', function () {
        var selection = document.getSelection();
        if (selection && selection.rangeCount && slotOf(selection.anchorNode)) {
            lastRange = selection.getRangeAt(0).cloneRange();
        }
    });

    document.querySelectorAll('[data-email-slot]').forEach(function (element) {
        var slot = element.dataset.emailSlot;
        element.contentEditable = 'true';
        element.spellcheck = true;
        element.addEventListener('focus', function () {
            lastSlot = element;
            post({ type: 'focus', slot: slot });
        });
        // textContent, not innerText: innerText applies CSS such as text-transform: uppercase.
        element.addEventListener('input', function () {
            post({ type: 'input', slot: slot, text: element.textContent || '' });
        });
        element.addEventListener('keydown', function (event) {
            if (event.key === 'Enter') {
                event.preventDefault();
                // A plain line break, which the email keeps with white-space: pre-line. execCommand is
                // deprecated, but it is the only way to insert text that keeps the browser's undo history.
                if (element.dataset.emailMultiline === 'true') {
                    document.execCommand('insertText', false, '\\n');
                }
            }
        });
        element.addEventListener('paste', function (event) {
            event.preventDefault();
            var text = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
            document.execCommand('insertText', false, text);
        });
    });

    port.onmessage = function (event) {
        var data = event.data;
        if (!data || data.source !== source || data.type !== 'insert-variable' || !lastSlot || !data.name) {
            return;
        }
        lastSlot.focus();
        var selection = document.getSelection();
        var range =
            lastRange && slotOf(lastRange.startContainer) === lastSlot ? lastRange : document.createRange();
        if (range !== lastRange) {
            range.selectNodeContents(lastSlot);
            range.collapse(false);
        }
        range.deleteContents();
        var node = pill(data.name);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        post({ type: 'input', slot: lastSlot.dataset.emailSlot, text: lastSlot.textContent || '' });
    };
    window.parent.postMessage({ source: source, type: 'connect' }, dashboardOrigin, [channel.port2]);
})`;

/**
 * Adds the editor's style and script to the email HTML. `dashboardOrigin` is the origin the iframe may
 * send its one connect message to, i.e. `window.location.origin` of the Dashboard.
 */
export function withInlineEditor(html: string, dashboardOrigin: string): string {
    const args = `${JSON.stringify(INLINE_EDITOR_SOURCE)}, ${JSON.stringify(dashboardOrigin)}`;
    // A JSON string can hold `</script>`, which would end the script element early.
    const safeArgs = args.replace(/</g, '\\u003c');
    const injection = `<style>${style}</style><script>${editorScript}(${safeArgs});</script>`;
    // A replacer function, because a replacement string would read `$&` or `$'` in the email.
    return html.includes('</body>') ? html.replace('</body>', () => `${injection}</body>`) : html + injection;
}
