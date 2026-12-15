// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/components/i18n/i18n-provider";
import { AiCategorizationPrivacyCard } from "@/components/settings/ai-categorization-privacy-card";
import type { AiCategorizationSettingsState } from "@/services/ai-categorization-service";

const sampleUserConfig = {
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

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify({ data }), {
    status,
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
    const zhSaved = settingsState(
      {
        mode: "third-party",
        enabled: true,
        sendsDataToThirdParty: true,
        providerLabel: "OpenAI 兼容服务",
        disclosure: "保存后的中文说明。",
      },
      { source: "user", userConfig: sampleUserConfig },
    );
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
          settingsState(
            {
              mode: "third-party",
              enabled: true,
              sendsDataToThirdParty: true,
              providerLabel: "OpenAI-compatible provider",
              disclosure: "Stale English disclosure.",
            },
            { source: "user", userConfig: sampleUserConfig },
          ),
        ),
      );
      await pendingPut.promise;
    });

    expect(screen.getByText("OpenAI 兼容服务")).toBeVisible();
    expect(screen.getByText("保存后的中文说明。")).toBeVisible();
    expect(screen.getByText("会发送交易文本")).toBeVisible();
    expect(screen.queryByText("Stale English disclosure.")).not.toBeInTheDocument();
  });

  it("keeps authoritative privacy flags when the follow-up GET fails or returns null after PUT", async () => {
    for (const getResponse of [
      new Response(JSON.stringify({ error: { message: "unavailable" } }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
      jsonResponse(null),
    ]) {
      const pendingPut = deferred<Response>();
      const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
        if (init?.method === "PUT") return pendingPut.promise;
        return getResponse.clone();
      });
      vi.stubGlobal("fetch", fetchMock);

      const { rerender, unmount } = render(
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
              disclosure: "仅使用本地规则，不会发送交易文本。",
            })}
          />
        </I18nProvider>,
      );

      await act(async () => {
        pendingPut.resolve(
          jsonResponse(
            settingsState(
              {
                mode: "third-party",
                enabled: true,
                sendsDataToThirdParty: true,
                providerLabel: "OpenAI-compatible provider",
                disclosure: "Sends transaction text to third party.",
              },
              { source: "user", userConfig: sampleUserConfig },
            ),
          ),
        );
        await pendingPut.promise;
      });

      expect(screen.getByText("会发送交易文本")).toBeVisible();
      expect(
        screen.queryByText("仅使用本地规则，不会发送交易文本。"),
      ).not.toBeInTheDocument();
      unmount();
    }
  });

  it("refetches current-locale metadata when a delayed DELETE reset finishes after switching language, and keeps authoritative state on failed GET", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);

    const pendingDelete = deferred<Response>();
    const zhReset = settingsState({
      mode: "third-party",
      enabled: true,
      sendsDataToThirdParty: true,
      providerLabel: "部署默认外部服务",
      disclosure: "恢复默认后的中文说明。",
    });
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "DELETE") return pendingDelete.promise;
      return jsonResponse(zhReset);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { rerender, unmount } = render(
      <I18nProvider locale="en" preference="en">
        <AiCategorizationPrivacyCard
          initialState={settingsState(
            {
              providerLabel: "Personal disabled",
              disclosure: "Local only.",
            },
            { source: "user", userConfig: { ...sampleUserConfig, enabled: false } },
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
              providerLabel: "个人已关闭",
              disclosure: "不会发送交易文本。",
            },
            { source: "user", userConfig: { ...sampleUserConfig, enabled: false } },
          )}
        />
      </I18nProvider>,
    );

    await act(async () => {
      pendingDelete.resolve(
        jsonResponse(
          settingsState({
            mode: "third-party",
            enabled: true,
            sendsDataToThirdParty: true,
            providerLabel: "Deployment third-party provider",
            disclosure: "Stale English default disclosure.",
          }),
        ),
      );
      await pendingDelete.promise;
    });

    expect(screen.getByText("恢复默认后的中文说明。")).toBeVisible();
    expect(screen.getByText("会发送交易文本")).toBeVisible();
    expect(screen.queryByRole("button", { name: "恢复部署默认" })).not.toBeInTheDocument();
    unmount();

    const pendingDeleteFail = deferred<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        if (init?.method === "DELETE") return pendingDeleteFail.promise;
        return new Response(null, { status: 503 });
      }),
    );

    const failView = render(
      <I18nProvider locale="en" preference="en">
        <AiCategorizationPrivacyCard
          initialState={settingsState(
            { providerLabel: "Personal disabled", disclosure: "Local only." },
            { source: "user", userConfig: { ...sampleUserConfig, enabled: false } },
          )}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Restore deployment defaults" }));
    failView.rerender(
      <I18nProvider locale="zh" preference="zh">
        <AiCategorizationPrivacyCard
          initialState={settingsState(
            { providerLabel: "个人已关闭", disclosure: "不会发送交易文本。" },
            { source: "user", userConfig: { ...sampleUserConfig, enabled: false } },
          )}
        />
      </I18nProvider>,
    );

    await act(async () => {
      pendingDeleteFail.resolve(
        jsonResponse(
          settingsState({
            mode: "third-party",
            enabled: true,
            sendsDataToThirdParty: true,
            providerLabel: "Deployment third-party provider",
            disclosure: "Deployment sends text.",
          }),
        ),
      );
      await pendingDeleteFail.promise;
    });

    expect(screen.getByText("会发送交易文本")).toBeVisible();
    expect(screen.queryByText("不会发送交易文本。")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "恢复部署默认" })).not.toBeInTheDocument();
  });

  it("does not let a late pre-mutation language refresh overwrite a completed save or reset", async () => {
    const zhPostSave = settingsState(
      {
        mode: "third-party",
        enabled: true,
        sendsDataToThirdParty: true,
        providerLabel: "OpenAI 兼容服务",
        disclosure: "最新中文隐私说明。",
      },
      { source: "user", userConfig: sampleUserConfig },
    );
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "PUT") {
        return jsonResponse(
          settingsState(
            {
              mode: "third-party",
              enabled: true,
              sendsDataToThirdParty: true,
              providerLabel: "OpenAI-compatible provider",
              disclosure: "English third-party disclosure.",
            },
            { source: "user", userConfig: sampleUserConfig },
          ),
        );
      }
      return jsonResponse(zhPostSave);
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

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));
    });
    expect(screen.getByText("Sends transaction text")).toBeVisible();

    await act(async () => {
      rerender(
        <I18nProvider locale="zh" preference="zh">
          <AiCategorizationPrivacyCard
            initialState={settingsState({
              providerLabel: "未启用 AI 分类",
              disclosure: "旧快照：不会发送交易文本。",
            })}
          />
        </I18nProvider>,
      );
    });

    expect(screen.getByText("会发送交易文本")).toBeVisible();
    expect(screen.getByText("最新中文隐私说明。")).toBeVisible();
    expect(
      screen.queryByText("旧快照：不会发送交易文本。"),
    ).not.toBeInTheDocument();
  });
});
