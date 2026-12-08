import type { Preview } from '@storybook/react';
import { Toaster } from 'sonner';
import '../src/style.css';

const preview: Preview = {
  decorators: [
    (Story) => (
      <div className="min-h-[300px] bg-[#F8FAFC] p-6">
        <Story />
        <Toaster position="top-center" richColors />
      </div>
    ),
  ],
  parameters: {
    controls: { expanded: true },
  },
};

export default preview;
