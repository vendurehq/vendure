import { Label } from '@/vdb/components/ui/label.js';
import { AssetFragment } from '@/vdb/graphql/fragments.js';
import { formatFileSize } from '@/vdb/lib/utils.js';
import { Trans } from '@lingui/react/macro';
import { ExternalLink } from 'lucide-react';

export interface AssetPropertiesProps {
    asset: AssetFragment;
}

export function AssetProperties({ asset }: Readonly<AssetPropertiesProps>) {
    return (
        <div className="space-y-4">
            <div>
                <Label>
                    <Trans>Source File</Trans>
                </Label>
                <a
                    href={asset.source}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm text-brand hover:underline"
                >
                    {asset.source.split('/').pop()}
                    <ExternalLink className="ml-1 h-3 w-3 inline" />
                </a>
            </div>

            <div>
                <Label>
                    <Trans>File Size</Trans>
                </Label>
                <p className="text-sm text-muted-foreground">
                    <bdi dir="ltr">{formatFileSize(asset.fileSize)}</bdi>
                </p>
            </div>

            <div>
                <Label>
                    <Trans>Dimensions</Trans>
                </Label>
                <p className="text-sm text-muted-foreground">
                    <bdi dir="ltr">
                        {asset.width} × {asset.height}
                    </bdi>
                </p>
            </div>
        </div>
    );
}
