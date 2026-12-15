import { createElement } from "react";
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { useUIStore } from "@/stores/uiStore";
import { en } from "./locales/en";
import { vi as viLocale } from "./locales/vi";
import { SUPPORTED_LANGUAGES, setI18nLanguage, translate, useTranslation } from "./index";

function SampleTranslated() {
  const { t, language } = useTranslation();
  return createElement(
    "div",
    null,
    createElement("span", { "data-testid": "lang" }, language),
    createElement("span", { "data-testid": "inbox" }, t("nav.inbox")),
    createElement("span", { "data-testid": "conv" }, t("emailList.conversationMany", { count: 5 })),
  );
}

describe("i18n", () => {
  beforeEach(() => {
    setI18nLanguage("en");
    useUIStore.setState({ language: "en" });
  });

  it("includes both English and Vietnamese in SUPPORTED_LANGUAGES", () => {
    expect(SUPPORTED_LANGUAGES).toEqual([
      { id: "en", label: "English" },
      { id: "vi", label: "Tiếng Việt" },
    ]);
  });

  it("defines identical translation keys for English and Vietnamese", () => {
    const enKeys = Object.keys(en).sort();
    const viKeys = Object.keys(viLocale).sort();
    expect(viKeys).toEqual(enKeys);
  });

  it("interpolates parameters and switches reactively between English and Vietnamese", () => {
    render(createElement(SampleTranslated));

    expect(screen.getByTestId("lang")).toHaveTextContent("en");
    expect(screen.getByTestId("inbox")).toHaveTextContent("Inbox");
    expect(screen.getByTestId("conv")).toHaveTextContent("5 conversations");

    act(() => {
      useUIStore.getState().setLanguage("vi");
    });

    expect(screen.getByTestId("lang")).toHaveTextContent("vi");
    expect(screen.getByTestId("inbox")).toHaveTextContent("Hộp thư đến");
    expect(screen.getByTestId("conv")).toHaveTextContent("5 hội thoại");
    expect(translate("date.yesterday")).toBe("Hôm qua");
  });
});
