import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { SortableAiKeyList, type AiKeyItem } from '@/components/SortableAiKeyList';

const meta: Meta<typeof SortableAiKeyList> = {
  title: 'Settings/SortableAiKeyList',
  component: SortableAiKeyList,
};

export default meta;
type Story = StoryObj<typeof SortableAiKeyList>;

export const InteractiveDragOrder: Story = {
  render: () => {
    const [items, setItems] = useState<AiKeyItem[]>([
      {
        id: '1',
        name: '主力 DeepSeek',
        provider: 'DEEPSEEK',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-flash',
        apiKeyMasked: 'sk-****1a2b',
        priority: 0,
        enabled: true,
      },
      {
        id: '2',
        name: '备用千问 VL',
        provider: 'QWEN',
        baseUrl: 'https://api-inference.modelscope.cn/v1',
        model: 'Qwen/Qwen2.5-VL-72B-Instruct',
        apiKeyMasked: 'ms-****9c8d',
        priority: 1,
        enabled: true,
      },
      {
        id: '3',
        name: '兜底 Gemini',
        provider: 'GEMINI',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash',
        apiKeyMasked: 'AIz****7e6f',
        priority: 2,
        enabled: true,
      },
    ]);

    return (
      <div className="max-w-lg">
        <SortableAiKeyList
          items={items}
          testingId={null}
          onReorder={setItems}
          onTest={() => {}}
          onDelete={(id) => setItems((prev) => prev.filter((x) => x.id !== id))}
        />
      </div>
    );
  },
};
