import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { AiProvider } from '@ykt/shared';
import { GripVertical, PlugZap, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export interface AiKeyItem {
  id: string;
  name: string;
  provider: AiProvider;
  baseUrl: string;
  model: string;
  apiKeyMasked: string;
  priority: number;
  enabled: boolean;
}

function SortableKeyRow({
  item,
  index,
  testingId,
  onTest,
  onDelete,
}: {
  item: AiKeyItem;
  index: number;
  testingId: string | null;
  onTest: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 20 : undefined,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`flex items-center justify-between gap-3 rounded-xl border bg-white px-3.5 py-3 ${
        isDragging ? 'border-[#2563EB] shadow-[0_12px_28px_-8px_rgba(37,99,235,0.25)]' : 'border-slate-200'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          aria-label="拖拽调整优先级"
          className="cursor-grab rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-4 w-4" />
        </button>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-slate-900">{item.name}</span>
            <Badge variant={index === 0 ? 'primary' : 'neutral'}>
              {index === 0 ? '主用 #1' : `备选 #${index + 1}`}
            </Badge>
          </div>
          <p className="mt-0.5 truncate text-xs text-slate-500 tabular-nums">
            {item.provider} · {item.model} · {item.apiKeyMasked}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={testingId === item.id}
          onClick={() => onTest(item.id)}
        >
          <PlugZap className="h-3.5 w-3.5" />
          {testingId === item.id ? '测试中' : '测试'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="删除密钥"
          className="text-slate-400 hover:bg-red-50 hover:text-[#DC2626]"
          onClick={() => onDelete(item.id)}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

export function SortableAiKeyList({
  items,
  testingId,
  onReorder,
  onTest,
  onDelete,
}: {
  items: AiKeyItem[];
  testingId: string | null;
  onReorder: (nextItems: AiKeyItem[]) => void;
  onTest: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = items.findIndex((i) => i.id === active.id);
    const newIndex = items.findIndex((i) => i.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    onReorder(arrayMove(items, oldIndex, newIndex));
  }

  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-4 py-6 text-center text-xs text-slate-500">
        尚未添加 AI 密钥。添加后支持拖拽调整故障回退顺序。
      </div>
    );
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
        <div className="space-y-2">
          {items.map((item, idx) => (
            <SortableKeyRow
              key={item.id}
              item={item}
              index={idx}
              testingId={testingId}
              onTest={onTest}
              onDelete={onDelete}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}
