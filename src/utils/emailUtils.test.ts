import {
  normalizeEmail,
  extractEmailAddress,
  splitAddressList,
  buildReplyAllRecipients,
  excludeSelfFromAddressArray,
} from "./emailUtils";

describe("normalizeEmail", () => {
  it("lowercases an email address", () => {
    expect(normalizeEmail("User@Example.COM")).toBe("user@example.com");
  });

  it("trims whitespace", () => {
    expect(normalizeEmail("  user@example.com  ")).toBe("user@example.com");
  });

  it("handles both trim and lowercase", () => {
    expect(normalizeEmail("  User@Example.COM  ")).toBe("user@example.com");
  });

  it("returns empty string for empty input", () => {
    expect(normalizeEmail("")).toBe("");
  });

  it("handles already normalized email", () => {
    expect(normalizeEmail("user@example.com")).toBe("user@example.com");
  });

  it("handles mixed-case local and domain parts", () => {
    expect(normalizeEmail("John.Doe@Gmail.Com")).toBe("john.doe@gmail.com");
  });
});

describe("extractEmailAddress & splitAddressList", () => {
  it("extracts lowercase bare email from display name format", () => {
    expect(extractEmailAddress('"Jane Doe" <Jane@Example.COM>')).toBe("jane@example.com");
    expect(extractEmailAddress("User@Example.COM")).toBe("user@example.com");
  });

  it("splits comma-separated addresses without breaking quoted display names", () => {
    expect(
      splitAddressList('"Doe, John" <john@example.com>, bob@example.com, "Alice" <alice@example.com>'),
    ).toEqual([
      '"Doe, John" <john@example.com>',
      "bob@example.com",
      '"Alice" <alice@example.com>',
    ]);
  });
});

describe("buildReplyAllRecipients", () => {
  it("excludes self from To and Cc regardless of case or display name format", () => {
    const result = buildReplyAllRecipients({
      replyTo: "Alice <alice@example.com>",
      toAddresses: '"Giang Le" <Me@Example.COM>, bob@example.com, ALICE@example.com',
      ccAddresses: "me@example.com, Carol <carol@example.com>, bob@example.com",
      selfEmails: ["me@example.com"],
    });

    expect(result).toEqual({
      to: ["Alice <alice@example.com>", "bob@example.com"],
      cc: ["Carol <carol@example.com>"],
    });
  });

  it("excludes self aliases as well", () => {
    const result = buildReplyAllRecipients({
      replyTo: "alice@example.com",
      toAddresses: "alias@company.com, bob@example.com",
      ccAddresses: "primary@company.com, carol@example.com",
      selfEmails: ["primary@company.com", "alias@company.com"],
    });

    expect(result).toEqual({
      to: ["alice@example.com", "bob@example.com"],
      cc: ["carol@example.com"],
    });
  });

  it("falls back to replyTo only when zero other recipients exist", () => {
    expect(
      buildReplyAllRecipients({
        replyTo: "me@example.com",
        toAddresses: "me@example.com",
        ccAddresses: null,
        selfEmails: ["me@example.com"],
      }),
    ).toEqual({
      to: ["me@example.com"],
      cc: [],
    });

    expect(excludeSelfFromAddressArray(["me@example.com", "bob@example.com"], ["Me@Example.com"])).toEqual([
      "bob@example.com",
    ]);
  });
});
