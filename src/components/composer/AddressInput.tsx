import { useState, useRef, useCallback, useEffect } from "react";
import { searchContacts, type DbContact } from "@/services/db/contacts";

export const ADDRESS_DRAG_MIME = "application/x-velo-address";

export interface DraggedAddressPayload {
  field: string;
  address: string;
  index: number;
}

interface AddressInputProps {
  label: string;
  fieldId?: string;
  addresses: string[];
  onChange: (addresses: string[]) => void;
  placeholder?: string;
  activeDrag?: DraggedAddressPayload | null;
  onDragAddressStart?: (payload: DraggedAddressPayload) => void;
  onDragAddressEnd?: () => void;
  onDropAddress?: (payload: DraggedAddressPayload, targetField: string, targetIndex?: number) => void;
}

export function AddressInput({
  label,
  fieldId = label.toLowerCase(),
  addresses,
  onChange,
  placeholder = "Add recipients...",
  activeDrag,
  onDragAddressStart,
  onDragAddressEnd,
  onDropAddress,
}: AddressInputProps) {
  const [inputValue, setInputValue] = useState("");
  const [suggestions, setSuggestions] = useState<DbContact[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(-1);
  const [isDropOver, setIsDropOver] = useState(false);
  const [localDrag, setLocalDrag] = useState<DraggedAddressPayload | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragDepthRef = useRef(0);

  const currentDrag = activeDrag !== undefined ? activeDrag : localDrag;

  const isAddressDragEvent = (e: React.DragEvent): boolean => {
    if (currentDrag) return true;
    const types = e.dataTransfer?.types;
    return Boolean(types && Array.from(types).includes(ADDRESS_DRAG_MIME));
  };

  const parseDraggedPayload = (e: React.DragEvent): DraggedAddressPayload | null => {
    const raw = e.dataTransfer?.getData(ADDRESS_DRAG_MIME);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<DraggedAddressPayload>;
        if (
          typeof parsed.field === "string" &&
          typeof parsed.address === "string" &&
          typeof parsed.index === "number"
        ) {
          return { field: parsed.field, address: parsed.address, index: parsed.index };
        }
      } catch {
        // fallback to in-memory drag state
      }
    }
    return currentDrag ?? null;
  };

  useEffect(() => {
    return () => {
      if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, []);

  const handleInputChange = useCallback(
    (value: string) => {
      setInputValue(value);
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
      if (value.length >= 2) {
        searchTimerRef.current = setTimeout(async () => {
          const results = await searchContacts(value, 5);
          setSuggestions(results);
          setShowSuggestions(results.length > 0);
          setSelectedIdx(-1);
        }, 200);
      } else {
        setSuggestions([]);
        setShowSuggestions(false);
      }
    },
    [],
  );

  const addAddress = useCallback(
    (address: string, shouldRefocus: boolean = true) => {
      const trimmed = address.trim();
      if (trimmed && !addresses.includes(trimmed)) {
        onChange([...addresses, trimmed]);
      }
      setInputValue("");
      setSuggestions([]);
      setShowSuggestions(false);
      if (shouldRefocus) {
        inputRef.current?.focus();
      }
    },
    [addresses, onChange],
  );

  const removeAddress = useCallback(
    (index: number) => {
      onChange(addresses.filter((_, i) => i !== index));
    },
    [addresses, onChange],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === "Tab" || e.key === ",") {
      e.preventDefault();
      if (showSuggestions && selectedIdx >= 0) {
        addAddress(suggestions[selectedIdx]!.email);
      } else if (inputValue.trim()) {
        addAddress(inputValue);
      }
    } else if (e.key === "Backspace" && !inputValue && addresses.length > 0) {
      removeAddress(addresses.length - 1);
    } else if (e.key === "ArrowDown" && showSuggestions) {
      e.preventDefault();
      setSelectedIdx((prev) => Math.min(prev + 1, suggestions.length - 1));
    } else if (e.key === "ArrowUp" && showSuggestions) {
      e.preventDefault();
      setSelectedIdx((prev) => Math.max(prev - 1, 0));
    } else if (e.key === "Escape") {
      setShowSuggestions(false);
    }
  };

  const applyDrop = (e: React.DragEvent, targetIndex?: number) => {
    const payload = parseDraggedPayload(e);
    if (!payload) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDropOver(false);

    if (onDropAddress) {
      onDropAddress(payload, fieldId, targetIndex);
      return;
    }

    // Standalone same-field reorder fallback
    if (payload.field === fieldId) {
      const next = addresses.filter((_, i) => i !== payload.index);
      const insertAt =
        targetIndex !== undefined
          ? targetIndex > payload.index
            ? targetIndex - 1
            : targetIndex
          : next.length;
      next.splice(Math.max(0, Math.min(insertAt, next.length)), 0, payload.address);
      onChange(next);
    }
  };

  return (
    <div
      data-testid={`address-field-${fieldId}`}
      onDragEnter={(e) => {
        if (!isAddressDragEvent(e)) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setIsDropOver(true);
      }}
      onDragOver={(e) => {
        if (!isAddressDragEvent(e)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        if (!isDropOver) setIsDropOver(true);
      }}
      onDragLeave={(e) => {
        if (!isAddressDragEvent(e)) return;
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setIsDropOver(false);
      }}
      onDrop={(e) => {
        if (!isAddressDragEvent(e)) return;
        applyDrop(e);
      }}
      className={`flex items-start gap-2 rounded-md px-1 -mx-1 transition-colors ${
        isDropOver ? "bg-accent/10 ring-1 ring-accent" : ""
      }`}
    >
      <span className="text-xs text-text-tertiary pt-1.5 w-8 shrink-0">
        {label}
      </span>
      <div className="flex-1 flex flex-wrap items-center gap-1 min-h-[32px] relative">
        {addresses.map((addr, idx) => {
          const isBeingDragged =
            currentDrag?.field === fieldId && currentDrag.index === idx;
          return (
            <span
              key={addr}
              draggable
              data-testid={`address-chip-${fieldId}-${idx}`}
              onDragStart={(e) => {
                const payload: DraggedAddressPayload = {
                  field: fieldId,
                  address: addr,
                  index: idx,
                };
                if (e.dataTransfer) {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData(ADDRESS_DRAG_MIME, JSON.stringify(payload));
                  e.dataTransfer.setData("text/plain", addr);
                }
                setLocalDrag(payload);
                onDragAddressStart?.(payload);
              }}
              onDragEnd={() => {
                dragDepthRef.current = 0;
                setIsDropOver(false);
                setLocalDrag(null);
                onDragAddressEnd?.();
              }}
              onDragOver={(e) => {
                if (!isAddressDragEvent(e)) return;
                e.preventDefault();
                e.stopPropagation();
                if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
              }}
              onDrop={(e) => {
                if (!isAddressDragEvent(e)) return;
                applyDrop(e, idx);
              }}
              className={`inline-flex items-center gap-1 bg-accent-light text-accent text-xs px-2 py-0.5 rounded-full cursor-grab active:cursor-grabbing transition-opacity select-none ${
                isBeingDragged ? "opacity-40" : ""
              }`}
            >
              {addr}
              <button
                type="button"
                onClick={() => onChange(addresses.filter((a) => a !== addr))}
                className="hover:text-danger text-[0.625rem] leading-none"
              >
                ×
              </button>
            </span>
          );
        })}
        <input
          ref={inputRef}
          type="text"
          value={inputValue}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={() => {
            // Delay to allow click on suggestion
            if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
            blurTimerRef.current = setTimeout(() => setShowSuggestions(false), 150);
            if (inputValue.trim()) addAddress(inputValue, false);
          }}
          placeholder={addresses.length === 0 ? placeholder : ""}
          aria-label={label}
          className="flex-1 min-w-[120px] bg-transparent text-sm text-text-primary outline-none placeholder:text-text-tertiary"
        />

        {/* Autocomplete dropdown */}
        {showSuggestions && (
          <div className="absolute top-full left-0 mt-1 w-full bg-bg-primary border border-border-primary rounded-md shadow-lg z-50 py-1">
            {suggestions.map((contact, i) => (
              <button
                type="button"
                key={contact.id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => addAddress(contact.email)}
                className={`w-full text-left px-3 py-1.5 text-sm hover:bg-bg-hover ${
                  i === selectedIdx ? "bg-bg-hover" : ""
                }`}
              >
                <div className="text-text-primary">
                  {contact.display_name ?? contact.email}
                </div>
                {contact.display_name && (
                  <div className="text-xs text-text-tertiary">
                    {contact.email}
                  </div>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
