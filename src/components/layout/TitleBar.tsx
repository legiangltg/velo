import { useState, useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, Square, X, Copy, Loader2, Check, AlertCircle } from "lucide-react";

const isMac = navigator.userAgent.includes("Macintosh");

interface TitleBarProps {
  syncStatus?: string | null;
  onDismissSyncStatus?: () => void;
}

export function TitleBar({ syncStatus, onDismissSyncStatus }: TitleBarProps) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    appWindow.isMaximized().then(setMaximized);

    // Listen for resize events to track maximize state
    let unlisten: (() => void) | undefined;
    appWindow.onResized(() => {
      appWindow.isMaximized().then(setMaximized);
    }).then((fn) => { unlisten = fn; });

    return () => { unlisten?.(); };
  }, []);

  const handleMinimize = () => getCurrentWindow().minimize();
  const handleMaximize = () => getCurrentWindow().toggleMaximize();
  const handleClose = () => getCurrentWindow().close();

  const isError = syncStatus?.startsWith("Sync failed") ?? false;
  const isDone = syncStatus === "Sync complete";

  return (
    <div
      data-tauri-drag-region
      className="flex items-center justify-between h-9 bg-sidebar-bg border-b border-border-primary select-none shrink-0"
    >
      {/* App title + compact sync status — left side (extra padding on macOS for traffic light buttons) */}
      <div data-tauri-drag-region className={`flex items-center gap-2.5 min-w-0 flex-1 pr-3 ${isMac ? "pl-20" : "pl-4"}`}>
        <span data-tauri-drag-region className="text-xs font-semibold text-sidebar-text tracking-wide shrink-0">
          Velo
        </span>
        {syncStatus && (
          <div
            data-tauri-drag-region
            title={syncStatus}
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] leading-tight max-w-[260px] min-w-0 ${
              isError
                ? "bg-danger/15 text-danger"
                : isDone
                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  : "bg-accent/12 text-accent"
            }`}
          >
            {isError ? (
              <AlertCircle size={12} className="shrink-0" />
            ) : isDone ? (
              <Check size={12} className="shrink-0" />
            ) : (
              <Loader2 size={12} className="shrink-0 animate-spin" />
            )}
            <span data-tauri-drag-region className="truncate">{syncStatus}</span>
            {isError && onDismissSyncStatus && (
              <button
                type="button"
                onClick={onDismissSyncStatus}
                className="shrink-0 hover:opacity-75"
                title="Dismiss"
              >
                <X size={11} />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Window controls — right side (hidden on macOS, uses native traffic lights) */}
      {!isMac && (
        <div className="flex items-center h-full">
          <button
            onClick={handleMinimize}
            className="h-full px-3.5 flex items-center justify-center text-sidebar-text/70 hover:bg-sidebar-hover transition-colors"
            title="Minimize"
          >
            <Minus size={14} />
          </button>
          <button
            onClick={handleMaximize}
            className="h-full px-3.5 flex items-center justify-center text-sidebar-text/70 hover:bg-sidebar-hover transition-colors"
            title={maximized ? "Restore" : "Maximize"}
          >
            {maximized ? <Copy size={12} /> : <Square size={12} />}
          </button>
          <button
            onClick={handleClose}
            className="h-full px-3.5 flex items-center justify-center text-sidebar-text/70 hover:bg-danger hover:text-white transition-colors"
            title="Close"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
