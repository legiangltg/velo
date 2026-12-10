import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const mockGetSidebarFolderCounts = vi.fn();

vi.mock("@dnd-kit/core", () => ({
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
}));

vi.mock("../accounts/AccountSwitcher", () => ({
  AccountSwitcher: () => <div data-testid="account-switcher" />,
}));
vi.mock("../labels/LabelForm", () => ({
  LabelForm: () => null,
}));
vi.mock("../ui/InputDialog", () => ({
  InputDialog: () => null,
}));

vi.mock("@/stores/uiStore", () => ({
  useUIStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({
        toggleSidebar: vi.fn(),
        sidebarNavConfig: null,
        inboxViewMode: "split",
        setInboxViewMode: vi.fn(),
        isSyncingFolder: null,
      }),
    { getState: () => ({ setSyncingFolder: vi.fn() }) },
  ),
}));

vi.mock("@/stores/composerStore", () => ({
  useComposerStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ openComposer: vi.fn() }),
}));

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ activeAccountId: "acc-1" }),
}));

vi.mock("@/stores/labelStore", () => ({
  useLabelStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      labels: [
        {
          id: "folder-UPS",
          accountId: "acc-1",
          name: "UPS",
          type: "user",
          colorBg: null,
          colorFg: null,
          sortOrder: 0,
        },
        {
          id: "label-Empty",
          accountId: "acc-1",
          name: "EmptyLabel",
          type: "user",
          colorBg: null,
          colorFg: null,
          sortOrder: 1,
        },
      ],
      loadLabels: vi.fn(),
      deleteLabel: vi.fn(),
    }),
}));

vi.mock("@/stores/contextMenuStore", () => ({
  useContextMenuStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ openMenu: vi.fn() }),
}));

vi.mock("@/stores/smartFolderStore", () => ({
  useSmartFolderStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      folders: [],
      unreadCounts: {},
      loadFolders: vi.fn(),
      refreshUnreadCounts: vi.fn(),
      createFolder: vi.fn(),
    }),
}));

vi.mock("@/stores/taskStore", () => ({
  useTaskStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ incompleteCount: 0 }),
}));

vi.mock("@/hooks/useRouteNavigation", () => ({
  useActiveLabel: () => "inbox",
  useActiveCategory: () => "Primary",
}));

vi.mock("@/router/navigate", () => ({
  navigateToLabel: vi.fn(),
}));

vi.mock("@/services/db/threads", () => ({
  getSidebarFolderCounts: (...args: unknown[]) => mockGetSidebarFolderCounts(...args),
}));

import { Sidebar } from "./Sidebar";

describe("Sidebar folder and label counts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSidebarFolderCounts.mockResolvedValue({
      navCounts: {
        inbox: 120,
        sent: 45,
        drafts: 3,
        trash: 8,
        all: 165,
      },
      labelCounts: {
        "folder-UPS": 19,
        "label-Empty": 0,
      },
      categoryCounts: {
        Primary: 95,
        Updates: 25,
      },
    });
  });

  it("renders counts for system folders, split-inbox categories, and custom labels/folders", async () => {
    render(<Sidebar collapsed={false} onAddAccount={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("nav-count-inbox")).toHaveTextContent("120");
    });

    expect(screen.getByTestId("nav-count-sent")).toHaveTextContent("45");
    expect(screen.getByTestId("nav-count-drafts")).toHaveTextContent("3");
    expect(screen.getByTestId("nav-count-trash")).toHaveTextContent("8");
    expect(screen.getByTestId("nav-count-all")).toHaveTextContent("165");
    expect(screen.getByText("19")).toBeInTheDocument();
    expect(screen.getByText("95")).toBeInTheDocument();
    expect(screen.getByText("25")).toBeInTheDocument();
    // Zero-count folders/labels stay clean without a "0" badge
    expect(screen.queryByTestId("nav-count-spam")).not.toBeInTheDocument();
  });
});
