import { useComposerStore } from "@/stores/composerStore";
import { createDraft as createDraftAction, updateDraft as updateDraftAction } from "@/services/emailActions";
import { buildRawEmail } from "@/utils/emailBuilder";
import { useAccountStore } from "@/stores/accountStore";

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribe: (() => void) | null = null;
let currentAccountId: string | null = null;
let isSaveInFlight = false;
let pendingSaveRequested = false;

const DEBOUNCE_MS = 3000;

async function saveDraft(): Promise<void> {
  if (isSaveInFlight) {
    pendingSaveRequested = true;
    return;
  }

  const state = useComposerStore.getState();
  // Capture the accountId at save time to avoid mismatch if user switches accounts during debounce
  const accountId = currentAccountId;
  if (!state.isOpen || !accountId) return;

  const accounts = useAccountStore.getState().accounts;
  const account = accounts.find((a) => a.id === accountId);
  if (!account) return;

  // Don't save empty drafts
  if (!state.bodyHtml && !state.subject && state.to.length === 0) return;

  isSaveInFlight = true;
  state.setIsSaving(true);

  try {
    const { resolveReplyHeaders } = await import("@/utils/replyHeaders");
    const { inReplyTo, references } = await resolveReplyHeaders(
      accountId,
      state.inReplyToMessageId,
    );

    const raw = buildRawEmail({
      from: account.email,
      to: state.to.length > 0 ? state.to : [""],
      cc: state.cc.length > 0 ? state.cc : undefined,
      bcc: state.bcc.length > 0 ? state.bcc : undefined,
      subject: state.subject,
      htmlBody: state.bodyHtml,
      inReplyTo,
      references,
      threadId: state.threadId ?? undefined,
      attachments: state.attachments.length > 0
        ? state.attachments.map((a) => ({
            filename: a.filename,
            mimeType: a.mimeType,
            content: a.content,
          }))
        : undefined,
    });

    const latestDraftId = useComposerStore.getState().draftId;
    const result = latestDraftId
      ? await updateDraftAction(accountId, latestDraftId, raw, state.threadId ?? undefined)
      : await createDraftAction(accountId, raw, state.threadId ?? undefined);

    if (result.data && typeof result.data === "object" && "draftId" in result.data) {
      useComposerStore.getState().setDraftId((result.data as { draftId: string }).draftId);
    }

    useComposerStore.getState().setLastSavedAt(Date.now());
  } catch (err) {
    console.error("Failed to auto-save draft:", err);
  } finally {
    isSaveInFlight = false;
    useComposerStore.getState().setIsSaving(false);
    if (pendingSaveRequested) {
      pendingSaveRequested = false;
      scheduleSave();
    }
  }
}

function scheduleSave(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(saveDraft, DEBOUNCE_MS);
}

/**
 * Start watching composerStore changes and auto-saving drafts.
 */
export function startAutoSave(accountId: string): void {
  stopAutoSave();
  currentAccountId = accountId;

  // Subscribe to store changes — trigger debounced save on any field change
  unsubscribe = useComposerStore.subscribe(
    (state, prevState) => {
      if (!state.isOpen) return;
      // Only save when content-relevant fields change
      if (
        state.bodyHtml !== prevState.bodyHtml ||
        state.subject !== prevState.subject ||
        state.to !== prevState.to ||
        state.cc !== prevState.cc ||
        state.bcc !== prevState.bcc ||
        state.attachments !== prevState.attachments
      ) {
        scheduleSave();
      }
    },
  );
}

/**
 * Stop auto-saving and clean up.
 */
export function stopAutoSave(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  currentAccountId = null;
  pendingSaveRequested = false;
}
