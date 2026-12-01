import { Button } from '@/vdb/components/ui/button.js';
import { cn } from '@/vdb/lib/utils.js';
import { useLingui } from '@lingui/react/macro';
import { Crosshair } from 'lucide-react';
import { forwardRef } from 'react';

export const DevModeButton = forwardRef<HTMLButtonElement, React.ComponentProps<typeof Button>>(
    (props, ref) => {
        const { className, ...rest } = props;
        const { t } = useLingui();
        return (
            <div className="relative">
                <Button
                    ref={ref}
                    aria-label={t`Show dev mode details`}
                    variant="secondary"
                    size="icon-xs"
                    // The button sits on the corner of the part it marks, so the 40px click
                    // area of `icon-xs` would take clicks from the part's own controls, such as
                    // a chip's close button or a nav item's chevron. The click target is the
                    // 24px button itself, as the design system does next to another control.
                    className={cn(
                        'absolute z-50 before:hidden bg-background text-dev-mode/70 hover:bg-background hover:text-dev-mode border border-dev-mode',
                        className,
                    )}
                    {...rest}
                >
                    <Crosshair />
                </Button>
            </div>
        );
    },
);
