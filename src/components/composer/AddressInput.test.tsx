import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { AddressInput } from "./AddressInput";

// Mock the contacts search
const mockSearchContacts = vi.fn().mockResolvedValue([]);
vi.mock("@/services/db/contacts", () => ({
  searchContacts: (...args: unknown[]) => mockSearchContacts(...args),
}));

describe("AddressInput debounce behavior", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockSearchContacts.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("should not search immediately on input change", () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <AddressInput label="To" addresses={[]} onChange={onChange} />,
    );

    const input = getByRole("textbox", { name: "To" });
    fireEvent.change(input, { target: { value: "jo" } });

    // Should NOT have searched yet (debounce not elapsed)
    expect(mockSearchContacts).not.toHaveBeenCalled();
  });

  it("should search after debounce period", async () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <AddressInput label="To" addresses={[]} onChange={onChange} />,
    );

    const input = getByRole("textbox", { name: "To" });
    fireEvent.change(input, { target: { value: "jo" } });

    // Advance past 200ms debounce
    await vi.advanceTimersByTimeAsync(250);
    expect(mockSearchContacts).toHaveBeenCalledWith("jo", 5);
  });

  it("should not search when input is too short", async () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <AddressInput label="To" addresses={[]} onChange={onChange} />,
    );

    const input = getByRole("textbox", { name: "To" });
    fireEvent.change(input, { target: { value: "j" } });

    await vi.advanceTimersByTimeAsync(250);
    expect(mockSearchContacts).not.toHaveBeenCalled();
  });

  it("should debounce rapid keystrokes", async () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <AddressInput label="To" addresses={[]} onChange={onChange} />,
    );

    const input = getByRole("textbox", { name: "To" });

    // Simulate rapid typing — each keystroke resets the debounce
    fireEvent.change(input, { target: { value: "jo" } });
    await vi.advanceTimersByTimeAsync(100);
    fireEvent.change(input, { target: { value: "joh" } });
    await vi.advanceTimersByTimeAsync(100);
    fireEvent.change(input, { target: { value: "john" } });

    // At this point 200ms haven't passed since the last change
    expect(mockSearchContacts).not.toHaveBeenCalled();

    // Now advance past debounce from last keystroke
    await vi.advanceTimersByTimeAsync(250);
    expect(mockSearchContacts).toHaveBeenCalledTimes(1);
    expect(mockSearchContacts).toHaveBeenCalledWith("john", 5);
  });

  it("keeps input focused after committing first recipient so second recipient can be typed smoothly", () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <AddressInput label="Cc" addresses={[]} onChange={onChange} />,
    );

    const input = getByRole("textbox", { name: "Cc" }) as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: "first@example.com" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith(["first@example.com"]);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
  });

  it("commits pending input on blur without stealing focus back", () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <div>
        <AddressInput label="Cc" addresses={["first@example.com"]} onChange={onChange} />
        <input aria-label="Subject" />
      </div>,
    );

    const ccInput = getByRole("textbox", { name: "Cc" });
    const subjectInput = getByRole("textbox", { name: "Subject" });
    ccInput.focus();
    fireEvent.change(ccInput, { target: { value: "second@example.com" } });
    subjectInput.focus();
    fireEvent.blur(ccInput);

    expect(onChange).toHaveBeenCalledWith(["first@example.com", "second@example.com"]);
    expect(document.activeElement).toBe(subjectInput);
  });
});
