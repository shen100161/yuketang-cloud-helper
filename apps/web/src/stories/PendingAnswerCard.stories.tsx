import type { Meta, StoryObj } from '@storybook/react';
import { PendingAnswerCard } from '@/components/PendingAnswerCard';

const meta: Meta<typeof PendingAnswerCard> = {
  title: 'Classroom/PendingAnswerCard',
  component: PendingAnswerCard,
};

export default meta;
type Story = StoryObj<typeof PendingAnswerCard>;

export const SingleChoiceUrgent: Story = {
  args: {
    item: {
      id: 'demo-1',
      yktAccountId: 'acc-1',
      lessonId: '10086',
      courseName: '高等数学（上）',
      problemId: '7042',
      problemType: 1,
      optionsJson: ['A', 'B', 'C', 'D'],
      maxChoices: 1,
      blanksCount: 0,
      slideCoverUrl: '',
      aiAnswerJson: {
        choices: ['B'],
        confidence: 0.94,
        reasoning: '结合前两页洛必达法则适用条件（0/0 型未定式），分子分母分别求导后极限为 1/2，对应选项 B。',
        provider: 'DEEPSEEK/deepseek-flash',
      },
      autoFallback: true,
      deadlineAt: new Date(Date.now() + 28_000).toISOString(),
      status: 'PENDING',
      resultNote: '',
      createdAt: new Date().toISOString(),
    },
    onDone: () => {},
  },
};

export const ShortAnswerLowConfidence: Story = {
  args: {
    item: {
      id: 'demo-2',
      yktAccountId: 'acc-1',
      lessonId: '10086',
      courseName: '工程热力学',
      problemId: '7099',
      problemType: 5,
      optionsJson: [],
      maxChoices: 0,
      blanksCount: 0,
      slideCoverUrl: '',
      aiAnswerJson: {
        text: '卡诺循环热效率仅取决于高温热源与低温热源的绝对温度。',
        confidence: 0.52,
        reasoning: '置信度低于阈值，已按安全优先策略转为半自动人工确认。',
        provider: 'QWEN/Qwen2.5-VL',
      },
      autoFallback: false,
      deadlineAt: new Date(Date.now() + 90_000).toISOString(),
      status: 'PENDING',
      resultNote: '',
      createdAt: new Date().toISOString(),
    },
    onDone: () => {},
  },
};
