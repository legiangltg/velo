import { useState, useEffect, useCallback } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Image from "@tiptap/extension-image";
import { Trash2, Pencil, Code } from "lucide-react";
import { TextField } from "@/components/ui/TextField";
import { EditorToolbar } from "@/components/composer/EditorToolbar";
import { useAccountStore } from "@/stores/accountStore";
import { sanitizeHtml } from "@/utils/sanitize";
import {
  getSignaturesForAccount,
  insertSignature,
  updateSignature,
  deleteSignature,
  type DbSignature,
} from "@/services/db/signatures";

function hasRichHtmlMarkup(html: string): boolean {
  return /<(table|thead|tbody|tr|td|th|div|span|font|center|style)\b|\sstyle\s*=/i.test(html);
}

export function SignatureEditor() {
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const [signatures, setSignatures] = useState<DbSignature[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [isHtmlMode, setIsHtmlMode] = useState(false);
  const [rawHtml, setRawHtml] = useState("");

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false } }),
      Image.configure({ inline: true, allowBase64: true }),
      Placeholder.configure({ placeholder: "Write your signature..." }),
    ],
    content: "",
    editorProps: {
      attributes: {
        class: "prose prose-sm max-w-none px-3 py-2 min-h-[80px] focus:outline-none text-text-primary text-xs",
      },
    },
  });

  const loadSignatures = useCallback(async () => {
    if (!activeAccountId) return;
    const sigs = await getSignaturesForAccount(activeAccountId);
    setSignatures(sigs);
  }, [activeAccountId]);

  useEffect(() => {
    loadSignatures();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadSignatures is stable, only re-run on activeAccountId change
  }, [activeAccountId]);

  const resetForm = useCallback(() => {
    setName("");
    setIsDefault(false);
    setEditingId(null);
    setShowForm(false);
    setIsHtmlMode(false);
    setRawHtml("");
    editor?.commands.setContent("");
  }, [editor]);

  const toggleHtmlMode = useCallback(() => {
    if (!editor) return;
    if (isHtmlMode) {
      // HTML → WYSIWYG: push rawHtml into editor
      editor.commands.setContent(rawHtml);
    } else {
      // WYSIWYG → HTML: capture editor content
      setRawHtml(editor.getHTML());
    }
    setIsHtmlMode(!isHtmlMode);
  }, [editor, isHtmlMode, rawHtml]);

  const handleSave = useCallback(async () => {
    if (!activeAccountId || !editor || !name.trim()) return;

    const bodyHtml = isHtmlMode ? rawHtml : editor.getHTML();

    if (editingId) {
      await updateSignature(editingId, { name: name.trim(), bodyHtml, isDefault });
    } else {
      await insertSignature({
        accountId: activeAccountId,
        name: name.trim(),
        bodyHtml,
        isDefault,
      });
    }

    resetForm();
    await loadSignatures();
  }, [activeAccountId, editor, name, isDefault, editingId, isHtmlMode, rawHtml, resetForm, loadSignatures]);

  const handleEdit = useCallback((sig: DbSignature) => {
    setEditingId(sig.id);
    setName(sig.name);
    setIsDefault(sig.is_default === 1);
    setRawHtml(sig.body_html);
    setShowForm(true);
    if (hasRichHtmlMarkup(sig.body_html)) {
      setIsHtmlMode(true);
    } else {
      setIsHtmlMode(false);
      editor?.commands.setContent(sig.body_html);
    }
  }, [editor]);

  const handleDelete = useCallback(async (id: string) => {
    await deleteSignature(id);
    if (editingId === id) resetForm();
    await loadSignatures();
  }, [editingId, resetForm, loadSignatures]);

  return (
    <div className="space-y-3">
      {signatures.map((sig) => (
        <div
          key={sig.id}
          className="py-2.5 px-3 bg-bg-secondary rounded-md"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-text-primary flex items-center gap-2">
                {sig.name}
                {sig.is_default === 1 && (
                  <span className="text-[0.625rem] bg-accent/10 text-accent px-1.5 py-0.5 rounded">
                    Default
                  </span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => handleEdit(sig)}
                className="p-1 text-text-tertiary hover:text-text-primary"
                title="Edit signature"
              >
                <Pencil size={13} />
              </button>
              <button
                onClick={() => handleDelete(sig.id)}
                className="p-1 text-text-tertiary hover:text-danger"
                title="Delete signature"
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>
          {sig.body_html && sig.body_html !== "<p></p>" && (
            <div
              data-testid={`signature-preview-${sig.id}`}
              className="mt-2 pt-2 border-t border-border-secondary prose prose-sm max-w-none text-xs text-text-primary overflow-x-auto"
              dangerouslySetInnerHTML={{ __html: sanitizeHtml(sig.body_html) }}
            />
          )}
        </div>
      ))}

      {showForm ? (
        <div className="border border-border-primary rounded-md p-3 space-y-2">
          <TextField
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Signature name"
          />
          <div className="border border-border-primary rounded overflow-hidden bg-bg-tertiary">
            <div className="flex items-center justify-between">
              {isHtmlMode ? (
                <span className="px-2 py-1 text-xs text-text-secondary">HTML source</span>
              ) : (
                <EditorToolbar editor={editor} />
              )}
              <button
                type="button"
                onClick={toggleHtmlMode}
                className={`flex items-center gap-1 px-2 py-1 mr-1 text-[0.6875rem] font-medium rounded transition-colors ${isHtmlMode ? "text-accent bg-accent/10" : "text-text-tertiary hover:text-text-primary"}`}
                title={isHtmlMode ? "Switch to visual editor" : "Edit HTML source"}
              >
                <Code size={13} />
                <span>{isHtmlMode ? "Visual" : "HTML"}</span>
              </button>
            </div>
            {isHtmlMode ? (
              <div>
                <textarea
                  value={rawHtml}
                  onChange={(e) => setRawHtml(e.target.value)}
                  placeholder="Paste or write HTML signature (e.g. <table>, <b>, <a>, <img>)..."
                  className="w-full px-3 py-2 min-h-[100px] bg-bg-tertiary text-text-primary text-xs font-mono focus:outline-none resize-y"
                  spellCheck={false}
                />
                <div className="border-t border-border-primary bg-bg-primary px-3 py-2">
                  <div className="text-[0.625rem] uppercase tracking-wider text-text-tertiary mb-1">
                    Preview
                  </div>
                  {rawHtml.trim() ? (
                    <div
                      data-testid="signature-html-preview"
                      className="prose prose-sm max-w-none text-xs text-text-primary overflow-x-auto"
                      dangerouslySetInnerHTML={{ __html: sanitizeHtml(rawHtml) }}
                    />
                  ) : (
                    <div className="text-xs text-text-tertiary italic">
                      Enter HTML above to preview your signature
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <EditorContent editor={editor} />
            )}
          </div>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-text-secondary">
              <input
                type="checkbox"
                checked={isDefault}
                onChange={(e) => setIsDefault(e.target.checked)}
                className="rounded"
              />
              Set as default
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleSave}
              disabled={!name.trim()}
              className="px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
            >
              {editingId ? "Update" : "Save"}
            </button>
            <button
              onClick={resetForm}
              className="px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary rounded-md transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => setShowForm(true)}
          className="text-xs text-accent hover:text-accent-hover"
        >
          + Add signature
        </button>
      )}
    </div>
  );
}
