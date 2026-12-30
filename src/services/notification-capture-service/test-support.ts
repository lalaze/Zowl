import type {
  AiCategorizationProvider,
  AiCategorizationRuntime,
} from "@/services/ai-categorization-service";
import type { CapturePlatform } from "@/services/notification-capture-service/platforms";

export const sourcePackages: Record<CapturePlatform, string> = {
  alipay: "com.eg.android.AlipayGphone",
  wechat: "com.tencent.mm",
  cmb: "cmb.pb",
  taobao: "com.taobao.taobao",
  pinduoduo: "com.xunmeng.pinduoduo",
  jd: "com.jingdong.app.mall",
  pupu: "com.pupumall.customer",
  xianyu: "com.taobao.idlefish",
};

/** An AI runtime whose model answers with the given functions, or with nothing. */
export function stubRuntime(
  provider: Partial<
    Pick<AiCategorizationProvider, "classifyBatch" | "extractOrderDetails" | "enabled">
  >,
): AiCategorizationRuntime {
  return {
    provider: {
      name: "openai-compatible",
      model: "stub-model",
      enabled: true,
      sendsDataToThirdParty: false,
      classifyBatch: async () => [],
      ...provider,
    },
    autoThreshold: 0.85,
    batchSize: 20,
    configurationFingerprint: "stub-fingerprint",
    metadata: {
      mode: "local",
      providerLabel: "stub",
      configured: true,
      enabled: true,
      sendsDataToThirdParty: false,
      model: "stub-model",
      disclosure: "",
      retentionPolicy: "",
    },
  };
}
