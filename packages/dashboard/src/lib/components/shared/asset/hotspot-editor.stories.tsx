import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';

import { withDescription } from '../../../../../.storybook/with-description.js';

import { HotspotEditor, HotspotPosition } from './hotspot-editor.js';

// A neutral technical drawing, inlined so the story needs no asset server.
const drawing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240">
  <rect width="400" height="240" fill="#f4f4f5"/>
  <g fill="none" stroke="#52525b" stroke-width="3">
    <circle cx="90" cy="160" r="50"/>
    <circle cx="310" cy="160" r="50"/>
    <path d="M90 160 L170 80 L270 80 L310 160 M170 80 L210 160 L90 160 M210 160 L270 80 M150 60 L190 60"/>
  </g>
</svg>`;

const asset = {
    preview: `data:image/svg+xml;utf8,${encodeURIComponent(drawing)}`,
    name: 'Technical drawing',
};

const items = [
    { id: 'rear-wheel', label: 'Rear wheel' },
    { id: 'frame', label: 'Frame' },
    { id: 'saddle', label: 'Saddle' },
    { id: 'front-wheel', label: 'Front wheel' },
];

const meta = {
    title: 'Framework/HotspotEditor',
    component: HotspotEditor,
    ...withDescription(import.meta.url, './hotspot-editor.js'),
    parameters: {
        layout: 'padded',
    },
    tags: ['autodocs'],
} satisfies Meta<typeof HotspotEditor>;

export default meta;
type Story = StoryObj<typeof meta>;

function StatefulHotspotEditor({
    initialPositions,
}: Readonly<{ initialPositions: Record<string, HotspotPosition> }>) {
    const [positions, setPositions] = useState<Record<string, HotspotPosition | undefined>>(initialPositions);
    const [selectedId, setSelectedId] = useState<string | null>('saddle');
    return (
        <HotspotEditor
            asset={asset}
            items={items}
            positions={positions}
            selectedId={selectedId}
            onSelectedIdChange={setSelectedId}
            onPositionChange={(id, position) =>
                setPositions(current => ({ ...current, [id]: position ?? undefined }))
            }
        />
    );
}

export const Playground: Story = {
    args: {} as Story['args'],
    render: () => (
        <StatefulHotspotEditor
            initialPositions={{
                'rear-wheel': { x: 22.5, y: 66.5 },
                frame: { x: 52.5, y: 33 },
                'front-wheel': { x: 77.5, y: 66.5 },
            }}
        />
    ),
};

export const Empty: Story = {
    args: {} as Story['args'],
    render: () => <StatefulHotspotEditor initialPositions={{}} />,
};
