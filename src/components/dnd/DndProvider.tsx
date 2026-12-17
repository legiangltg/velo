import { useState, type ReactNode } from "react";
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  DragOverlay,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/core";
import { useThreadStore, type Thread } from "@/stores/threadStore";
import { confirmGroupedThreadDelete, hasGroupedThreads } from "@/stores/confirmDialogStore";
import { useAccountStore } from "@/stores/accountStore";
import {
  addThreadLabel,
  removeThreadLabel,
  trashThread,
  spamThread,
  archiveThread,
  moveThread,
  starThread,
} from "@/services/emailActions";

// Map sidebar IDs to Gmail label IDs (same as EmailList)
const LABEL_MAP: Record<string, string> = {
  inbox: "INBOX",
  starred: "STARRED",
  sent: "SENT",
  drafts: "DRAFT",
  trash: "TRASH",
  spam: "SPAM",
  snoozed: "SNOOZED",
  all: "",
};

export interface DragData {
  threadIds: string[];
  sourceLabel: string;
}

/**
 * Determine which Gmail labels to add/remove when moving threads between labels.
 * Returns null if no change should be made (same label, or invalid).
 */
export function resolveLabelChange(
  targetSidebarId: string,
  sourceLabel: string,
): { addLabelIds: string[]; removeLabelIds: string[] } | null {
  const targetGmailId = LABEL_MAP[targetSidebarId] ?? targetSidebarId;
  const sourceGmailId = LABEL_MAP[sourceLabel] ?? sourceLabel;

  // No-op if same label
  if (targetGmailId === sourceGmailId) return null;

  // Dragging to trash: add TRASH, remove source (if specific)
  if (targetGmailId === "TRASH") {
    const removeLabelIds = sourceGmailId && sourceGmailId !== "" ? [sourceGmailId] : [];
    return { addLabelIds: ["TRASH"], removeLabelIds };
  }

  // Dragging from "all mail": only add target (don't remove anything)
  if (sourceLabel === "all" || sourceGmailId === "") {
    if (!targetGmailId) return null;
    return { addLabelIds: [targetGmailId], removeLabelIds: [] };
  }

  // Normal case: add target, remove source
  if (!targetGmailId) return null;
  return { addLabelIds: [targetGmailId], removeLabelIds: [sourceGmailId] };
}

interface DndProviderProps {
  children: ReactNode;
}

export function DndProvider({ children }: DndProviderProps) {
  const [dragData, setDragData] = useState<DragData | null>(null);
  const removeThreads = useThreadStore((s) => s.removeThreads);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
  );

  const handleDragStart = (event: DragStartEvent) => {
    const data = event.active.data.current as DragData | undefined;
    if (data) {
      setDragData(data);
    }
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { over } = event;
    setDragData(null);

    if (!over || !dragData || !activeAccountId) return;

    const targetLabel = over.id as string;
    const change = resolveLabelChange(targetLabel, dragData.sourceLabel);
    if (!change) return;

    if (targetLabel === "trash") {
      const allThreads = useThreadStore.getState().threads;
      const targetThreads = dragData.threadIds
        .map((id) => allThreads.find((t) => t.id === id))
        .filter((t): t is Thread => Boolean(t));
      if (
        hasGroupedThreads(targetThreads) &&
        !(await confirmGroupedThreadDelete(targetThreads, false))
      ) {
        return;
      }
    }

    try {
      const account = useAccountStore.getState().accounts.find((a) => a.id === activeAccountId);
      const isImap = account?.provider === "imap";

      for (const threadId of dragData.threadIds) {
        if (isImap) {
          if (targetLabel === "trash") {
            await trashThread(activeAccountId, threadId, []);
          } else if (targetLabel === "spam") {
            await spamThread(activeAccountId, threadId, [], true);
          } else if (targetLabel === "archive") {
            await archiveThread(activeAccountId, threadId, []);
          } else if (targetLabel === "starred") {
            await starThread(activeAccountId, threadId, [], true);
          } else if (targetLabel === "inbox") {
            await moveThread(activeAccountId, threadId, [], "INBOX");
          } else {
            await moveThread(activeAccountId, threadId, [], targetLabel);
          }
        } else {
          for (const labelId of change.addLabelIds) {
            await addThreadLabel(activeAccountId, threadId, labelId);
          }
          for (const labelId of change.removeLabelIds) {
            await removeThreadLabel(activeAccountId, threadId, labelId);
          }
        }
      }
      // Remove from current view
      removeThreads(dragData.threadIds);
    } catch (err) {
      console.error("Failed to move threads:", err);
    }
  };

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      {children}
      <DragOverlay dropAnimation={null}>
        {dragData && (
          <div className="bg-accent text-white text-sm font-medium px-3 py-1.5 rounded-lg shadow-lg pointer-events-none">
            {dragData.threadIds.length === 1
              ? "1 conversation"
              : `${dragData.threadIds.length} conversations`}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}
