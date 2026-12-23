import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { TasksPage } from "./TasksPage";
import { useAccountStore } from "@/stores/accountStore";
import { useUIStore } from "@/stores/uiStore";

const mockGetTasksForAccount = vi.fn();
const mockGetSubtasks = vi.fn();
const mockGetIncompleteTaskCount = vi.fn();
const mockNavigateToLabel = vi.fn();

vi.mock("@/services/db/tasks", () => ({
  getTasksForAccount: (...args: unknown[]) => mockGetTasksForAccount(...args),
  insertTask: vi.fn(),
  completeTask: vi.fn(),
  uncompleteTask: vi.fn(),
  deleteTask: vi.fn(),
  getSubtasks: (...args: unknown[]) => mockGetSubtasks(...args),
  getIncompleteTaskCount: (...args: unknown[]) => mockGetIncompleteTaskCount(...args),
}));

vi.mock("@/services/tasks/taskManager", () => ({
  handleRecurringTaskCompletion: vi.fn(),
}));

vi.mock("@/router/navigate", () => ({
  navigateToLabel: (...args: unknown[]) => mockNavigateToLabel(...args),
}));

describe("TasksPage linked email navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUIStore.getState().setLanguage("en");
    useAccountStore.setState({
      accounts: [
        { id: "acc-1", email: "one@example.com", displayName: "One", avatarUrl: null, isActive: true },
        { id: "acc-2", email: "two@example.com", displayName: "Two", avatarUrl: null, isActive: true },
      ],
      activeAccountId: "acc-2",
    });
    mockGetSubtasks.mockResolvedValue([]);
    mockGetIncompleteTaskCount.mockResolvedValue(1);
    mockGetTasksForAccount.mockResolvedValue([
      {
        id: "task-1",
        account_id: "acc-2",
        title: "Reply to invoice",
        description: null,
        priority: "high",
        is_completed: 0,
        completed_at: null,
        due_date: null,
        parent_id: null,
        thread_id: "thread-99",
        thread_account_id: "acc-2",
        thread_subject: "Invoice #2026-08",
        sort_order: 0,
        recurrence_rule: null,
        next_recurrence_at: null,
        tags_json: "[]",
        created_at: 1000,
        updated_at: 1000,
      },
    ]);
  });

  it("loads tasks for activeAccountId and opens linked email thread on click", async () => {
    render(<TasksPage />);

    await vi.waitFor(() => {
      expect(mockGetTasksForAccount).toHaveBeenCalledWith("acc-2", false);
      expect(screen.getByText("Reply to invoice")).toBeInTheDocument();
    });

    const emailBtn = screen.getByRole("button", { name: /Invoice #2026-08/i });
    fireEvent.click(emailBtn);

    expect(mockNavigateToLabel).toHaveBeenCalledWith("all", { threadId: "thread-99" });
  });
});
