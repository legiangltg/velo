import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { CalDavSettings } from "./CalDavSettings";
import type { DbAccount } from "@/services/db/accounts";

const mockDiscover = vi.fn().mockResolvedValue({ caldavUrl: null });
const mockTestCalDav = vi.fn();
const mockUpdateAccountCalDav = vi.fn();

vi.mock("@/services/calendar/autoDiscovery", () => ({
  discoverCalDavSettings: (...args: unknown[]) => mockDiscover(...args),
  testCalDavConnection: (...args: unknown[]) => mockTestCalDav(...args),
}));

vi.mock("@/services/db/accounts", () => ({
  updateAccountCalDav: (...args: unknown[]) => mockUpdateAccountCalDav(...args),
}));

vi.mock("@/services/calendar/providerFactory", () => ({
  removeCalendarProvider: vi.fn(),
}));

function makeAccount(overrides: Partial<DbAccount>): DbAccount {
  return {
    id: "acc-1",
    email: "first@example.com",
    display_name: "First",
    avatar_url: null,
    access_token: null,
    refresh_token: null,
    token_expires_at: null,
    history_id: null,
    last_sync_at: null,
    is_active: 1,
    created_at: 1000,
    provider: "imap",
    imap_host: "imap.example.com",
    imap_port: 993,
    imap_security: "tls",
    smtp_host: "smtp.example.com",
    smtp_port: 465,
    smtp_security: "tls",
    imap_username: "first@example.com",
    caldav_url: "https://cal1.example.com/",
    caldav_username: "first@example.com",
    caldav_password: "pw1",
    caldav_principal_url: null,
    caldav_home_url: null,
    calendar_provider: "caldav",
    accept_invalid_certs: 0,
    auth_method: "password",
    oauth_provider: null,
    oauth_client_id: null,
    oauth_client_secret: null,
    ...overrides,
  };
}

describe("CalDavSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resets form inputs when switching to a different account", () => {
    const first = makeAccount({});
    const second = makeAccount({
      id: "acc-2",
      email: "second@example.com",
      caldav_url: "https://cal2.example.com/",
      caldav_username: "second-user",
      caldav_password: "pw2",
    });

    const { rerender } = render(<CalDavSettings account={first} onSaved={vi.fn()} />);
    expect(screen.getByLabelText("CalDAV Server URL")).toHaveValue("https://cal1.example.com/");
    expect(screen.getByLabelText("Username")).toHaveValue("first@example.com");
    expect(screen.getByLabelText("Password / App Password")).toHaveValue("pw1");

    rerender(<CalDavSettings account={second} onSaved={vi.fn()} />);
    expect(screen.getByLabelText("CalDAV Server URL")).toHaveValue("https://cal2.example.com/");
    expect(screen.getByLabelText("Username")).toHaveValue("second-user");
    expect(screen.getByLabelText("Password / App Password")).toHaveValue("pw2");
  });
});
