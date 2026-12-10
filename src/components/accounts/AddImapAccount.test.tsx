import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@/components/ui/Modal", () => ({
  Modal: ({ children, title }: { children: React.ReactNode; title: string }) => (
    <div>
      <h1>{title}</h1>
      {children}
    </div>
  ),
}));

vi.mock("@/services/db/accounts", () => ({
  insertImapAccount: vi.fn(),
  insertOAuthImapAccount: vi.fn(),
}));

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ addAccount: vi.fn() }),
}));

vi.mock("@/services/oauth/oauthFlow", () => ({
  startProviderOAuthFlow: vi.fn(),
}));

vi.mock("@/services/oauth/oauthTokenManager", () => ({
  startMicrosoftOAuthSignIn: vi.fn(),
}));

vi.mock("@/services/db/settings", () => ({
  getSetting: vi.fn().mockResolvedValue(null),
  getSecureSetting: vi.fn().mockResolvedValue(null),
}));

import { AddImapAccount } from "./AddImapAccount";

describe("AddImapAccount presets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows Gmail preset button and fills imap.gmail.com / smtp.gmail.com", () => {
    render(
      <AddImapAccount
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Gmail" }));
    expect(screen.getByText(/imap\.gmail\.com:993/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Email Address"), {
      target: { value: "user@gmail.com" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "abcd efgh ijkl mnop" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByLabelText("IMAP Server")).toHaveValue("imap.gmail.com");
    expect(screen.getByLabelText("Port")).toHaveValue(993);

    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    expect(screen.getByLabelText("SMTP Server")).toHaveValue("smtp.gmail.com");
    expect(screen.getByLabelText("Port")).toHaveValue(465);
  });

  it("pre-selects Gmail preset when initialPreset='gmail'", () => {
    render(
      <AddImapAccount
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        onBack={vi.fn()}
        initialPreset="gmail"
      />,
    );

    expect(screen.getByText(/Gmail IMAP preset selected/)).toBeInTheDocument();
  });

  it("strips spaces from grouped 16-letter Gmail App Passwords during Test Connection", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke)
      .mockResolvedValueOnce("Connected")
      .mockResolvedValueOnce({ success: true, message: "OK" });

    render(
      <AddImapAccount
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        onBack={vi.fn()}
        initialPreset="gmail"
      />,
    );

    fireEvent.change(screen.getByLabelText("Email Address"), {
      target: { value: " user@gmail.com " },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "abcd efgh ijkl mnop" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));

    fireEvent.click(screen.getByRole("button", { name: "Test Connection" }));

    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("imap_test_connection", {
        config: expect.objectContaining({
          host: "imap.gmail.com",
          username: "user@gmail.com",
          password: "abcdefghijklmnop",
        }),
      });
      expect(invoke).toHaveBeenCalledWith("smtp_test_connection", {
        config: expect.objectContaining({
          host: "smtp.gmail.com",
          username: "user@gmail.com",
          password: "abcdefghijklmnop",
        }),
      });
    });
  });

  it("supports OAuth2 for Gmail (Google), Outlook (Microsoft), Yahoo, and Custom while keeping iCloud on Password", () => {
    render(
      <AddImapAccount
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    // Custom allows selecting Google, Microsoft, or Yahoo OAuth2 providers
    fireEvent.click(screen.getByRole("button", { name: "OAuth2 (XOAUTH2)" }));
    const select = screen.getByLabelText("OAuth Identity Provider") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["google", "microsoft", "yahoo"]);

    // Gmail preset offers both Password and OAuth2 (Google)
    fireEvent.click(screen.getByRole("button", { name: "Gmail" }));
    expect(screen.getByRole("button", { name: "Password" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "OAuth2 (XOAUTH2)" }));
    expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeInTheDocument();

    // Yahoo preset offers both Password and OAuth2 (Yahoo)
    fireEvent.click(screen.getByRole("button", { name: "Yahoo" }));
    expect(screen.getByRole("button", { name: "Password" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "OAuth2 (XOAUTH2)" }));
    expect(screen.getByRole("button", { name: "Sign in with Yahoo" })).toBeInTheDocument();

    // Outlook / 365 offers both OAuth2 (Microsoft) and Password
    fireEvent.click(screen.getByRole("button", { name: "Outlook / 365" }));
    expect(screen.getByRole("button", { name: "Password" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in with Microsoft" })).toBeInTheDocument();

    // iCloud uses Password (App-Specific Password) only, since Apple does not support third-party IMAP OAuth2
    fireEvent.click(screen.getByRole("button", { name: "iCloud" }));
    expect(screen.queryByRole("button", { name: "OAuth2 (XOAUTH2)" })).not.toBeInTheDocument();
    expect(screen.getByText(/does not support OAuth2\/XOAUTH2/i)).toBeInTheDocument();
  });
});
