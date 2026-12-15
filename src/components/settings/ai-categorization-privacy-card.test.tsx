// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/components/i18n/i18n-provider";
import { AiCategorizationPrivacyCard } from "@/components/settings/ai-categorization-privacy-card";
import type { AiCategorizationSettingsState } from "@/services/ai-categorization-service";

function settingsState(
  overrides: Partial<AiCategorizationSettingsState["effectiveMetadata"]>,
  extra: Partial<AiCategorizationSettingsState> = {},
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
    ...extra,
  };
}

function jsonResponse(data: unknown) {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

  it("refetches current-locale metadata when a delayed PUT save finishes after switching language", async () => {
    const pendingPut = deferred<Response>();
    const zhSaved = settingsState({
      providerLabel: "OpenAI 兼容服务",
      disclosure: "保存后的中文说明。",
    });
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "PUT") return pendingPut.promise;
      return jsonResponse(zhSaved);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(
      <I18nProvider locale="en" preference="en">
        <AiCategorizationPrivacyCard
          initialState={settingsState({
            providerLabel: "AI categorization disabled",
            disclosure: "Only local rules run.",
          })}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));

    rerender(
      <I18nProvider locale="zh" preference="zh">
        <AiCategorizationPrivacyCard
          initialState={settingsState({
            providerLabel: "未启用 AI 分类",
            disclosure: "仅使用本地规则。",
          })}
        />
      </I18nProvider>,
    );

    await act(async () => {
      pendingPut.resolve(
        jsonResponse(
          settingsState({
            providerLabel: "OpenAI-compatible provider",
            disclosure: "Stale English disclosure.",
          }),
        ),
      );
      await pendingPut.promise;
    });

    expect(screen.getByText("OpenAI 兼容服务")).toBeVisible();
    expect(screen.getByText("保存后的中文说明。")).toBeVisible();
    expect(screen.queryByText("Stale English disclosure.")).not.toBeInTheDocument();
  });

  it("refetches current-locale metadata when a delayed DELETE reset finishes after switching language", async () => {
    const pendingDelete = deferred<Response>();
    const zhReset = settingsState({
      providerLabel: "未启用 AI 分类",
      disclosure: "恢复默认后的中文说明。",
    });
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "DELETE") return pendingDelete.promise;
      return jsonResponse(zhReset);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(window, "confirm").mockReturnValue(true);

    const userConfig = {
      enabled: true,
      provider: "openai-compatible" as const,
      baseUrl: "https://api.example.com/v1",
      model: "gpt-test",
      responseMode: "json_schema" as const,
      autoThreshold: 0.85,
      batchSize: 20,
      timeoutMs: 30_000,
      allowInsecureHttp: false,
      apiKeyConfigured: true,
      updatedAt: "2026-07-15T00:00:00.000Z",
    };

    const { rerender } = render(
      <I18nProvider locale="en" preference="en">
        <AiCategorizationPrivacyCard
          initialState={settingsState(
            {
              providerLabel: "OpenAI-compatible provider",
              disclosure: "User English disclosure.",
            },
            { source: "user", userConfig },
          )}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Restore deployment defaults" }));

    rerender(
      <I18nProvider locale="zh" preference="zh">
        <AiCategorizationPrivacyCard
          initialState={settingsState(
            {
              providerLabel: "OpenAI 兼容服务",
              disclosure: "用户中文说明。",
            },
            { source: "user", userConfig },
          )}
        />
      </I18nProvider>,
    );

    await act(async () => {
      pendingDelete.resolve(
        jsonResponse(
          settingsState({
            providerLabel: "AI categorization disabled",
            disclosure: "Stale English default disclosure.",
          }),
        ),
      );
      await pendingDelete.promise;
    });

    expect(screen.getByText("恢复默认后的中文说明。")).toBeVisible();
    expect(
      screen.queryByText("Stale English default disclosure."),
    ).not.toBeInTheDocument();
  });
});
