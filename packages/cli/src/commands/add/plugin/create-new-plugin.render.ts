import { log } from '@clack/prompts';

export function render(output: { plugin: string; dir: string; addedTo: string }): void {
    log.success(
        `Created ${output.plugin} in ${output.dir}, and added it to the plugins in ${output.addedTo}`,
    );
}
