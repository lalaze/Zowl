// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";

import { I18nProvider } from "@/components/i18n/i18n-provider";
import { AiCategorizationPrivacyCard } from "@/components/settings/ai-categorization-privacy-card";
import type { AiCategorizationSettingsState } from "@/services/ai-categorization-service";

function settingsState(
  overrides: Partial<AiCategorizationSettingsState["effectiveMetadata"]>,
): AiCategorizationSettingsState {
  return {
    source: "environment",
    effectiveMetadata: {
      mode: "off",
      providerLabel: "AI categorization disabled",
      configured: true,
      enabled: false,
      sendsDataToThirdParty: false,
      model: null,
      disclosure: "Only local rules run.",
      retentionPolicy: "No data leaves this server.",
      ...overrides,
    },
    configurationError: null,
    secretStorageAvailable: true,
    userConfig: null,
  };
}

afterEach(cleanup);

describe("AiCategorizationPrivacyCard", () => {
  it("updates server-localized metadata on refresh without discarding unsaved form edits", () => {
    const initial = settingsState({
      providerLabel: "AI categorization disabled",
      disclosure: "Only local rules run.",
    });
    const { rerender } = render(
      <I18nProvider locale="en" preference="en">
        <AiCategorizationPrivacyCard initialState={initial} />
      </I18nProvider>,
    );

    const modelInput = screen.getByLabelText("Model name");
    fireEvent.change(modelInput, { target: { value: "gpt-draft-model" } });
    expect(modelInput).toHaveValue("gpt-draft-model");

    const localized = settingsState({
      providerLabel: "未启用 AI 分类",
      disclosure: "仅使用本地规则。",
    });
    rerender(
      <I18nProvider locale="zh" preference="zh">
        <AiCategorizationPrivacyCard initialState={localized} />
      </I18nProvider>,
    );

    expect(screen.getByText("未启用 AI 分类")).toBeVisible();
    expect(screen.getByText("仅使用本地规则。")).toBeVisible();
    expect(screen.getByLabelText("模型名称")).toHaveValue("gpt-draft-model");
  });
});
