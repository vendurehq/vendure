import { ContentLanguageMenu } from './content-language-menu.js';
import { MarketPicker } from './market-picker.js';
import { ScopeSwitcher } from './scope-switcher.js';

/**
 * @description
 * The Channel switcher of Dashboards before 4.0.0. It renders the {@link ScopeSwitcher}, the
 * {@link MarketPicker} and the {@link ContentLanguageMenu}, which replace it.
 *
 * @deprecated Use {@link ScopeSwitcher}, {@link MarketPicker} and {@link ContentLanguageMenu}.
 * Removed with Channel.
 */
export function ChannelSwitcher() {
    return (
        <>
            <ScopeSwitcher />
            <MarketPicker />
            <ContentLanguageMenu />
        </>
    );
}
