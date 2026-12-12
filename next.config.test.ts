import { expect, it } from "vitest";

import { fileLimits } from "@/services/file-storage-service";
import { screenshotUploadLimits } from "@/services/screenshot-recognition-service";

import nextConfig from "./next.config";

it("lets the largest uploads through the proxy body copy", () => {
  const limit = nextConfig.experimental?.proxyClientMaxBodySize;
  // The upload routes allow this much multipart framing on top of the file limits.
  expect(limit).toBeGreaterThan(screenshotUploadLimits.totalBytes + 1024 * 1024);
  expect(limit).toBeGreaterThan(fileLimits.bill + 512 * 1024);
});
