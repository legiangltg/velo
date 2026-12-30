import { useCallback, useRef } from "react";
import { EmailList } from "./EmailList";
import { ReadingPane } from "./ReadingPane";
import { useUIStore } from "@/stores/uiStore";
import { useActiveLabel, useSelectedThreadId } from "@/hooks/useRouteNavigation";
import { navigateToLabel } from "@/router/navigate";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";

function ResizableEmailLayout() {
  const emailListWidth = useUIStore((s) => s.emailListWidth);
  const setEmailListWidth = useUIStore((s) => s.setEmailListWidth);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const clampWidth = (raw: number) => {
    const containerW = containerRef.current?.offsetWidth ?? window.innerWidth;
    const maxW = Math.max(240, Math.min(800, containerW - 320));
    return Math.min(maxW, Math.max(240, raw));
  };

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = listRef.current?.offsetWidth ?? emailListWidth;

    const handleMouseMove = (ev: MouseEvent) => {
      const newWidth = clampWidth(startWidth + (ev.clientX - startX));
      if (listRef.current) listRef.current.style.width = `${newWidth}px`;
    };

    const handleMouseUp = (ev: MouseEvent) => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      const finalWidth = clampWidth(startWidth + (ev.clientX - startX));
      setEmailListWidth(finalWidth);
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }, [emailListWidth, setEmailListWidth]);

  return (
    <div ref={containerRef} className="flex flex-1 min-w-0 flex-row">
      <EmailList width={emailListWidth} listRef={listRef} />
      <div
        onMouseDown={handleMouseDown}
        className="w-1.5 cursor-col-resize bg-border-primary hover:bg-accent/50 active:bg-accent transition-colors shrink-0"
      />
      <ReadingPane />
    </div>
  );
}

function ResizableBottomEmailLayout() {
  const emailListHeight = useUIStore((s) => s.emailListHeight ?? 40);
  const setEmailListHeight = useUIStore((s) => s.setEmailListHeight);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const computePct = (clientY: number, startY: number, startHeightPx: number) => {
    const totalH = containerRef.current?.offsetHeight || 600;
    const nextPx = startHeightPx + (clientY - startY);
    const pct = Math.round((nextPx / totalH) * 100);
    return Math.min(75, Math.max(20, pct));
  };

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeightPx =
      listRef.current?.offsetHeight ??
      Math.round(((containerRef.current?.offsetHeight ?? 600) * emailListHeight) / 100);

    const handleMouseMove = (ev: MouseEvent) => {
      const pct = computePct(ev.clientY, startY, startHeightPx);
      if (listRef.current) listRef.current.style.height = `${pct}%`;
    };

    const handleMouseUp = (ev: MouseEvent) => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setEmailListHeight(computePct(ev.clientY, startY, startHeightPx));
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
  }, [emailListHeight, setEmailListHeight]);

  return (
    <div ref={containerRef} className="flex flex-1 min-w-0 flex-col">
      <EmailList heightPct={emailListHeight} listRef={listRef} />
      <div
        onMouseDown={handleMouseDown}
        className="h-1.5 cursor-row-resize bg-border-primary hover:bg-accent/50 active:bg-accent transition-colors shrink-0"
      />
      <ReadingPane />
    </div>
  );
}

export function MailLayout() {
  const readingPanePosition = useUIStore((s) => s.readingPanePosition);
  const selectedThreadId = useSelectedThreadId();
  const activeLabel = useActiveLabel();

  if (readingPanePosition === "right") {
    return (
      <ErrorBoundary name="EmailLayout">
        <ResizableEmailLayout />
      </ErrorBoundary>
    );
  }

  if (readingPanePosition === "bottom") {
    return (
      <ErrorBoundary name="EmailLayout">
        <ResizableBottomEmailLayout />
      </ErrorBoundary>
    );
  }

  // Hidden reading pane: show list by default, or full-width reader with Back button when a thread is selected
  if (selectedThreadId) {
    return (
      <div className="flex flex-1 min-w-0 flex-row">
        <ErrorBoundary name="ReadingPane">
          <ReadingPane onBack={() => navigateToLabel(activeLabel)} />
        </ErrorBoundary>
      </div>
    );
  }

  return (
    <div className="flex flex-1 min-w-0 flex-row">
      <ErrorBoundary name="EmailList">
        <EmailList />
      </ErrorBoundary>
    </div>
  );
}
