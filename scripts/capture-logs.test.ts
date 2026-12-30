import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

import { parseLogContent, scanMirror } from "./capture-logs/analysis";
import { readLastReviewed, writeLastReviewed } from "./capture-logs/log-files";
import { parseAdbDevices, parseRemoteListing, planPull } from "./capture-logs/pull";
import { formatScanReport } from "./capture-logs/report";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "zowl-capture-logs-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("capture-logs parsing and planning", () => {
  it("dates a December line at the top of a January file in the previous year", () => {
    const entries = parseLogContent(
      "2027-01-01.log",
      "12-31 23:59:58.000 (previous line repeated 3 more times)\n01-01 00:00:01.000 service connected\n",
    );
    expect(entries.map((entry) => entry.timestamp)).toEqual([
      "2026-12-31 23:59:58.000",
      "2027-01-01 00:00:01.000",
    ]);
  });

  it("parses log lines using the year from the file name and attaches unparseable lines", () => {
    const entries = parseLogContent(
      "2026-11-17.log",
      [
        "11-17 09:46:13.123 service connected",
        "unexpected continuation line",
        "11-17 09:46:14.500 window-state wechat window=12 class=LauncherUI",
      ].join("\n") + "\n",
    );

    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      file: "2026-11-17.log",
      line: 1,
      day: "2026-11-17",
      timestamp: "2026-11-17 09:46:13.123",
      message: "service connected",
    });
    expect(entries[1]).toMatchObject({
      line: 2,
      timestamp: "2026-11-17 09:46:13.123",
      timestampMs: entries[0].timestampMs,
      message: "unexpected continuation line",
    });
    expect(entries[2]).toMatchObject({
      line: 3,
      timestamp: "2026-11-17 09:46:14.500",
    });
  });

  it("plans pulls with gz size check, always pulling .log, deleting superseded .log, keeping local-only, and ignoring foreign files", () => {
    const plan = planPull(
      [
        { name: "2026-11-15.log.gz", size: 500 },
        { name: "2026-11-16.log.gz", size: 800 },
        { name: "2026-11-17.log.gz", size: 900 },
        { name: "2026-11-18.log", size: 300 },
        { name: "2026-11-18.log.gz.tmp", size: 12 },
        { name: "random.txt", size: 10 },
      ],
      [
        { name: "2026-11-10.log.gz", size: 400 },
        { name: "2026-11-15.log.gz", size: 500 },
        { name: "2026-11-16.log.gz", size: 700 },
        { name: "2026-11-17.log", size: 1500 },
        { name: "2026-11-18.log", size: 300 },
        { name: "last-reviewed", size: 11 },
      ],
    );

    expect(plan.pull).toEqual([
      "2026-11-16.log.gz",
      "2026-11-17.log.gz",
      "2026-11-18.log",
    ]);
    expect(plan.deleteLocal).toEqual(["2026-11-17.log"]);
    expect(plan.keepLocal).toEqual(["2026-11-10.log.gz", "2026-11-15.log.gz"]);
  });

  it("parses adb devices and remote ls -l listings", () => {
    expect(
      parseAdbDevices(
        "List of devices attached\nABC123\tdevice\nOFFLINE1\toffline\n192.0.2.1:37123\tdevice\n",
      ),
    ).toEqual(["ABC123", "192.0.2.1:37123"]);

    const listing = [
      "total 32",
      "-rw-rw---- 1 u0_a123 ext_data_rw 1024 2026-11-16 23:59 2026-11-16.log.gz",
      "-rw-rw---- 1 u0_a123 ext_data_rw 2048 2026-11-17 09:46 2026-11-17.log",
      "-rw-rw---- 1 u0_a123 ext_data_rw 50 2026-11-17 09:46 2026-11-17.log.gz.tmp",
    ].join("\r\n");

    expect(parseRemoteListing(listing)).toEqual([
      { name: "2026-11-16.log.gz", size: 1024 },
      { name: "2026-11-17.log", size: 2048 },
    ]);
  });
});

describe("capture-logs scan", () => {
  it("flags a reminder without a later capture", () => {
    const dir = createTempDir();
    writeFileSync(path.join(dir, "2026-11-17.log"), [
      "11-17 08:00:00.000 window-state xianyu window=1 class=FpFullViewCompatDialog",
      "11-17 08:00:15.000 payment left without a capture: reminder xianyu",
      "11-17 09:00:15.000 payment left without a capture: reminder taobao",
      "11-17 09:00:20.000 captured taobao parser=taobao_payment_page_v1 merchant=false",
    ].join("\n"));
    expect(scanMirror({ dir }).suspiciousFlows).toMatchObject([{
      strong: true,
      signals: [{ id: "missing-payment-reminder", count: 1 }],
    }]);
  });

  it("detects uncaptured cashier and strong payment-code-left flows while ignoring captured flows and plain browsing", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "2026-11-17.log"),
      [
        // Flow 1: plain browsing (not suspicious)
        "11-17 08:00:00.000 window-state wechat window=1 class=LauncherUI",
        "11-17 08:00:05.000 look wechat window=1 class=LauncherUI texts=0 partial=false",
        "11-17 08:00:06.000 rejected wechat parser=wechat_payment_page_v1 reason=page_window_changed",
        // Flow 2: captured Taobao payment (not suspicious)
        "11-17 09:00:00.000 window-state taobao window=10 class=CashierActivity",
        "11-17 09:00:02.000 cashier-text taobao window=10 lines=4 amounts=1 offers=0",
        "11-17 09:00:05.000 captured taobao parser=taobao_cashier_v1 merchant=true",
        // Flow 3: uncaptured payment-code-left (suspicious + strong)
        "11-17 12:00:00.000 window-state wechat window=20 class=WalletOfflineEntranceUI",
        "11-17 12:00:01.000 payment-code shown window=20",
        "11-17 12:00:15.000 payment-code left without a capture: reminder",
        // Flow 4: uncaptured Alipay cashier (suspicious, not strong)
        "11-17 15:00:00.000 window-state alipay window=30 class=FlyBirdWindowActivity",
        "11-17 15:00:02.000 cashier-text alipay window=30 lines=5 amounts=2 offers=1",
        "11-17 15:00:03.000 rejected alipay parser=alipay_payment_page_ocr_v1 reason=multiple_amounts",
      ].join("\n") + "\n",
    );

    const result = scanMirror({ dir, gapSeconds: 180 });
    expect(result.days).toHaveLength(1);
    expect(result.days[0].capturedCount).toBe(1);
    expect(result.days[0].suspiciousFlowCount).toBe(2);

    expect(result.suspiciousFlows).toHaveLength(2);
    expect(result.suspiciousFlows[0]).toMatchObject({
      strong: true,
      start: "2026-11-17 12:00:00.000",
      end: "2026-11-17 12:00:15.000",
      startRef: "2026-11-17.log:7",
      endRef: "2026-11-17.log:9",
      platforms: ["wechat"],
      windowClasses: ["WalletOfflineEntranceUI"],
      signals: [
        { id: "payment-code", count: 1 },
        { id: "payment-code-left", count: 1 },
      ],
    });
    expect(result.suspiciousFlows[1]).toMatchObject({
      strong: false,
      start: "2026-11-17 15:00:00.000",
      end: "2026-11-17 15:00:03.000",
      startRef: "2026-11-17.log:10",
      endRef: "2026-11-17.log:12",
      platforms: ["alipay"],
      windowClasses: ["FlyBirdWindowActivity"],
      signals: [
        { id: "cashier-text", count: 1 },
        { id: "rejected-ocr", count: 1 },
      ],
    });

    const report = formatScanReport(result);
    expect(report).toContain("STRONG");
    expect(report).toContain("payment-code-left(1)");
    expect(report).toContain("2026-11-17.log:10 .. 2026-11-17.log:12");
  });

  it("flags WeChat cashiers that were never read", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "2026-11-23.log"),
      [
        // A mini-program cashier whose window reports no class of its own.
        "11-23 08:00:00.000 window-state wechat window=354 class=FrameLayout",
        "11-23 08:00:00.200 window-state wechat window=351 class=AppBrandTaskProxyUI",
        "11-23 08:00:00.300 window-state wechat window=353 class=WalletBrandUI",
        "11-23 08:00:00.400 look wechat window=354 class=unknown texts=0 partial=false",
        // A Taobao order paid in WeChat.
        "11-23 12:00:00.000 window-state wechat window=474 class=FrameLayout",
        "11-23 12:00:00.100 window-state taobao window=471 class=CashDeskActivity",
        // The same, read and captured.
        "11-23 16:00:00.000 window-state taobao window=571 class=CashDeskActivity",
        "11-23 16:00:00.100 payment window wechat window=574 joined by cash desk",
        "11-23 16:00:06.000 captured wechat parser=wechat_payment_page_ocr_v1 merchant=false",
        // A chat is not a payment.
        "11-23 20:00:00.000 window-state wechat window=9 class=LauncherUI",
        "11-23 20:00:00.100 window-state wechat window=700 class=FrameLayout",
      ].join("\n") + "\n",
    );

    const { suspiciousFlows } = scanMirror({ dir });
    expect(suspiciousFlows.map((flow) => flow.signals)).toEqual([
      [{ id: "wechat-cashier", count: 2 }],
      [{ id: "taobao-cash-desk", count: 1 }],
    ]);
  });

  it("flags an empty WeChat window returning to Dianping only when no payment was captured", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "2026-11-23.log"),
      [
        "11-23 08:00:00.000 window-state wechat window=20 class=FrameLayout",
        "11-23 08:00:00.100 window-state wechat window=8 class=LauncherUI",
        "11-23 08:00:01.000 look wechat window=20 class=unknown texts=0 partial=false",
        "11-23 08:00:08.000 look wechat window=21 active window belongs to com.dianping.v1",
        "11-23 08:00:08.200 look wechat window=21 active window belongs to com.dianping.v1",
        "11-23 10:00:00.000 look wechat window=22 class=unknown texts=0 partial=false",
        "11-23 10:00:05.000 captured wechat parser=wechat_payment_page_ocr_v1 merchant=false",
        "11-23 10:00:06.000 look wechat window=23 active window belongs to com.dianping.v1",
        "11-23 12:00:00.000 look wechat window=24 class=LauncherUI texts=0 partial=false",
        "11-23 12:00:02.000 look wechat window=25 active window belongs to com.dianping.v1",
        "11-23 14:00:00.000 look wechat window=26 class=unknown texts=0 partial=false",
        "11-23 14:01:00.000 look wechat window=27 active window belongs to com.dianping.v1",
      ].join("\n"),
    );
    const { suspiciousFlows } = scanMirror({ dir });
    expect(suspiciousFlows.map((flow) => flow.signals)).toEqual([
      [{ id: "wechat-dianping-return", count: 1 }],
    ]);
    expect(suspiciousFlows[0].strong).toBe(false);
  });

  it("flags Pinduoduo orders paid elsewhere or noticed as paid without a capture", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "2026-11-29.log"),
      [
        // Paid in WeChat, whose cashier was never read: the pay screen and the paid notice.
        "11-29 10:00:00.000 window-state pinduoduo window=9723 class=PayActivity",
        "11-29 10:00:00.400 window-state wechat window=9726 class=WxaLiteAppTransparentLiteUI",
        "11-29 10:00:14.000 page pinduoduo window=9727 kind=paid-notice lines=16 doneLine=true doneWord=1 method=none after=[]",
        // The same, captured in WeChat.
        "11-29 16:00:00.000 window-state pinduoduo window=9823 class=PayActivity",
        "11-29 16:00:00.300 payment window wechat window=9826 joined by cash desk",
        "11-29 16:00:06.000 captured wechat parser=wechat_payment_page_ocr_v1 merchant=false",
        "11-29 16:00:10.000 page pinduoduo window=9827 kind=paid-notice lines=16 doneLine=true doneWord=1 method=none after=[]",
        // A Pupu order paid in Alipay.
        "11-29 18:00:00.000 captured alipay parser=alipay_payment_page_v1 merchant=true",
        "11-29 18:00:03.000 page pupu window=9900 kind=paid-notice lines=47 buttons=0 doneLine=true doneWord=1",
        // An ordinary Pinduoduo page.
        "11-29 20:00:00.000 page pinduoduo window=9950 kind=other lines=40 doneLine=false doneWord=0 method=none after=[]",
      ].join("\n") + "\n",
    );

    const { suspiciousFlows } = scanMirror({ dir });
    expect(suspiciousFlows.map((flow) => flow.signals)).toEqual([
      [
        { id: "pinduoduo-pay", count: 1 },
        { id: "paid-notice", count: 1 },
      ],
    ]);
  });

  it("reads .log.gz in day/part order across parts and next day and detects service-down gaps", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "2026-11-17.log.gz"),
      gzipSync(
        [
          "11-17 08:00:00.000 process start pid=100 version=1.0.22 (35) android=35 device=Test zone=UTC",
          "11-17 08:00:00.050 previous process pid=99 ended 11-17 07:00:00.000 reason=freezer status=0 importance=300 description=frozen",
          "11-17 10:00:00.000 window-state pinduoduo window=40 class=OrderActivity",
          "11-17 10:00:02.000 page pinduoduo window=40 kind=order-panel amounts=1",
        ].join("\n") + "\n",
      ),
    );
    // Continuation of the same flow in part 2 (within gapSeconds) gets captured -> not suspicious.
    writeFileSync(
      path.join(dir, "2026-11-17.2.log"),
      [
        "11-17 10:00:10.000 captured pinduoduo parser=pdd_panel_v1 merchant=false",
        "11-17 23:50:00.000 service unbound",
      ].join("\n") + "\n",
    );
    writeFileSync(
      path.join(dir, "2026-11-18.log"),
      [
        "11-18 00:05:00.000 process start pid=200 version=1.0.23 (36) android=35 device=Test zone=UTC",
        "11-18 00:05:01.000 service connected",
      ].join("\n") + "\n",
    );

    const result = scanMirror({ dir });
    expect(result.filesScanned).toEqual([
      "2026-11-17.log.gz",
      "2026-11-17.2.log",
      "2026-11-18.log",
    ]);
    expect(result.suspiciousFlows).toHaveLength(0);
    expect(result.days).toHaveLength(2);
    expect(result.days[0].processStarts).toEqual([
      {
        timestamp: "2026-11-17 08:00:00.000",
        version: "1.0.22 (35)",
        lineRef: "2026-11-17.log.gz:1",
      },
    ]);
    expect(result.days[0].previousProcessExits).toEqual([
      {
        timestamp: "2026-11-17 08:00:00.050",
        reason: "freezer",
        description: "frozen",
        lineRef: "2026-11-17.log.gz:2",
      },
    ]);
    expect(result.days[0].serviceDownGaps).toEqual([
      {
        start: "2026-11-17 23:50:00.000",
        end: "2026-11-18 00:05:00.000",
        durationSeconds: 900,
        startEvent: "service unbound",
        endEvent: "process start",
        startRef: "2026-11-17.2.log:2",
        endRef: "2026-11-18.log:1",
      },
    ]);
  });

  it("applies --since/--until filtering and defaults --since from last-reviewed", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "2026-11-01.log"),
      "11-01 10:00:00.000 payment-code left without a capture: reminder\n",
    );
    writeFileSync(
      path.join(dir, "2026-11-15.log"),
      "11-15 10:00:00.000 payment-code left without a capture: reminder\n",
    );
    writeFileSync(
      path.join(dir, "2026-11-18.log"),
      "11-18 10:00:00.000 payment-code left without a capture: reminder\n",
    );

    // Without last-reviewed: defaults to 7 days before newest (2026-11-11 .. 2026-11-18).
    const defaultScan = scanMirror({ dir });
    expect(defaultScan.since).toBe("2026-11-11");
    expect(defaultScan.until).toBe("2026-11-18");
    expect(defaultScan.filesScanned).toEqual(["2026-11-15.log", "2026-11-18.log"]);

    // With last-reviewed: defaults --since to that date.
    writeLastReviewed(dir, "2026-11-17");
    expect(readLastReviewed(dir)).toBe("2026-11-17");
    const reviewedScan = scanMirror({ dir });
    expect(reviewedScan.since).toBe("2026-11-17");
    expect(reviewedScan.filesScanned).toEqual(["2026-11-18.log"]);

    // Explicit --since / --until override last-reviewed.
    const explicitScan = scanMirror({
      dir,
      since: "2026-11-01",
      until: "2026-11-15",
    });
    expect(explicitScan.filesScanned).toEqual(["2026-11-01.log", "2026-11-15.log"]);
  });

  it("flags an uncaptured cashier window that follows a captured cashier window within one flow", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "2026-11-20.log"),
      [
        "11-20 10:00:00.000 window-state alipay window=100 class=MspContainerActivity",
        "11-20 10:00:01.000 cashier-text alipay window=100 lines=8 amounts=1 offers=0 frame=amount",
        "11-20 10:00:02.000 cashier amount read alipay parser=alipay_payment_page_v1",
        "11-20 10:00:04.000 cashier-text alipay window=100 lines=7 amounts=1 offers=0 frame=settled paid=true",
        "11-20 10:00:04.010 captured alipay parser=alipay_payment_page_v1 merchant=false",
        // Second cashier window within 180s with amount read and no capture.
        "11-20 10:01:05.000 window-state alipay window=200 class=MspContainerActivity",
        "11-20 10:01:05.100 cashier-text alipay window=200 lines=9 amounts=1 offers=0 frame=amount",
        "11-20 10:01:05.110 cashier amount read alipay parser=alipay_payment_page_v1",
      ].join("\n") + "\n",
    );

    const result = scanMirror({ dir, gapSeconds: 180 });
    expect(result.days[0].capturedCount).toBe(1);
    expect(result.days[0].suspiciousFlowCount).toBe(1);
    expect(result.suspiciousFlows).toHaveLength(1);
    expect(result.suspiciousFlows[0].signals).toContainEqual({
      id: "uncaptured-cashier",
      count: 1,
    });
    expect(formatScanReport(result)).toContain("uncaptured-cashier(1)");
  });

  it("ignores repeated cashier-text after capture, fingerprint returns, and cashier windows without an amount", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "2026-11-20.log"),
      [
        // Flow 1: same cashier window repeats cashier-text after its capture.
        "11-20 10:00:00.000 window-state alipay window=300 class=MspContainerActivity",
        "11-20 10:00:01.000 cashier-text alipay window=300 lines=8 amounts=1 offers=0 frame=amount",
        "11-20 10:00:03.000 cashier-text alipay window=300 lines=7 amounts=1 offers=0 frame=settled paid=true",
        "11-20 10:00:03.010 captured alipay parser=alipay_payment_page_v1 merchant=false",
        "11-20 10:00:03.100 cashier-text alipay window=300 lines=7 amounts=1 offers=0 frame=settled paid=false",
        "11-20 10:00:03.500 cashier-text alipay window=300 lines=9 amounts=1 offers=0 frame=settled paid=false",
        // Flow 2: cashier window leaves for fingerprint dialog and returns with the same id before capture.
        "11-20 11:00:00.000 window-state alipay window=400 class=MspContainerActivity",
        "11-20 11:00:01.000 cashier-text alipay window=400 lines=8 amounts=1 offers=0 frame=amount",
        "11-20 11:00:02.000 window-state alipay window=401 class=FpFullViewCompatDialog",
        "11-20 11:00:04.000 window-state alipay window=400 class=MspContainerActivity",
        "11-20 11:00:04.100 cashier-text alipay window=400 lines=7 amounts=1 offers=0 frame=settled paid=true",
        "11-20 11:00:04.110 captured alipay parser=alipay_payment_page_v1 merchant=false",
        // Flow 3: an authentication window of the cashier shows no amount, then the cashier is captured.
        "11-20 12:00:00.000 cashier-text alipay window=700 lines=21 amounts=1 offers=0 frame=amount",
        "11-20 12:00:01.000 window-state alipay window=701 class=FpFullViewCompatDialog",
        "11-20 12:00:04.000 cashier-text alipay window=702 lines=6 amounts=0 offers=0 frame=none",
        "11-20 12:00:10.000 cashier-text alipay window=700 lines=10 amounts=1 offers=0 frame=settled paid=true",
        "11-20 12:00:10.010 captured alipay parser=alipay_payment_page_v1 merchant=true",
      ].join("\n") + "\n",
    );

    const result = scanMirror({ dir, gapSeconds: 180 });
    expect(result.days[0].capturedCount).toBe(3);
    expect(result.days[0].suspiciousFlowCount).toBe(0);
    expect(result.suspiciousFlows).toHaveLength(0);
  });

  it("marks a flow strong when one app's cashier showed an amount and asked for the fingerprint and nothing was captured", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "2026-11-21.log"),
      [
        // Flow 1: Xianyu's embedded cashier, the fingerprint prompt, the overlay, back to Xianyu.
        "11-21 10:00:00.000 window-state xianyu window=101 class=FishFlutterBoostTransparencyActivity",
        "11-21 10:00:00.300 window-state xianyu window=102 class=MiniProgressDialog",
        "11-21 10:00:00.500 ocr xianyu window=102 role=CASHIER",
        "11-21 10:00:01.000 window-state xianyu window=103 class=MspContainerActivity",
        "11-21 10:00:01.200 cashier-text xianyu window=103 lines=8 amounts=1 offers=1",
        "11-21 10:00:01.210 cashier amount read xianyu parser=xianyu_payment_page_ocr_v1",
        "11-21 10:00:01.300 window-state xianyu window=104 class=FpFullViewCompatDialog",
        "11-21 10:00:01.700 window-state xianyu window=105 class=Dialog",
        "11-21 10:00:02.700 window-state xianyu window=101 class=FishFlutterBoostActivity",
        // Flow 2: the same, captured.
        "11-21 12:00:00.000 cashier-text taobao window=201 lines=8 amounts=1 offers=0",
        "11-21 12:00:00.010 cashier amount read taobao parser=taobao_payment_page_ocr_v1",
        "11-21 12:00:00.500 window-state taobao window=202 class=FpFullViewCompatDialog",
        "11-21 12:00:02.000 captured taobao parser=taobao_payment_page_v1 merchant=false",
        // Flow 3: Alipay's cashier asks for the fingerprint first, then shows the amount.
        "11-21 14:00:00.000 window-state alipay window=301 class=FpFullViewCompatDialog",
        "11-21 14:00:01.000 cashier-text alipay window=302 lines=8 amounts=1 offers=0 frame=amount",
        "11-21 14:00:01.010 cashier amount read alipay parser=alipay_payment_page_v1",
        // Flow 4: an amount in one app and a fingerprint prompt in another are not one payment.
        "11-21 16:00:00.000 cashier amount read pupu parser=pupu_payment_page_v1",
        "11-21 16:00:30.000 window-state xianyu window=401 class=FpFullViewCompatDialog",
      ].join("\n") + "\n",
    );

    const { suspiciousFlows } = scanMirror({ dir, gapSeconds: 180 });
    expect(suspiciousFlows.map((flow) => [flow.strong, flow.signals])).toEqual([
      [
        true,
        [
          { id: "cashier-text", count: 1 },
          { id: "cashier-amount", count: 1 },
          { id: "ocr-attempt", count: 1 },
          { id: "uncaptured-identity-check", count: 1 },
        ],
      ],
      [
        true,
        [
          { id: "cashier-text", count: 1 },
          { id: "cashier-amount", count: 1 },
          { id: "uncaptured-identity-check", count: 1 },
        ],
      ],
      [false, [{ id: "cashier-amount", count: 1 }]],
    ]);
  });

  it("counts multiple uncaptured cashier windows in a captured flow and ignores flows where every window is captured", () => {
    const dir = createTempDir();
    writeFileSync(
      path.join(dir, "2026-11-20.log"),
      [
        // Flow 1: two distinct cashier windows, both captured -> not suspicious.
        "11-20 10:00:00.000 cashier-text taobao window=500 lines=8 amounts=1 offers=0",
        "11-20 10:00:02.000 captured taobao parser=taobao_payment_page_v1 merchant=false",
        "11-20 10:01:00.000 cashier-text taobao window=501 lines=8 amounts=1 offers=0",
        "11-20 10:01:02.000 captured taobao parser=taobao_payment_page_v1 merchant=false",
        // Flow 2: one captured window followed by two distinct uncaptured windows -> uncaptured-cashier(2).
        "11-20 12:00:00.000 cashier-text alipay window=600 lines=8 amounts=1 offers=0 frame=amount",
        "11-20 12:00:02.000 captured alipay parser=alipay_payment_page_v1 merchant=false",
        "11-20 12:00:30.000 cashier-text alipay window=601 lines=8 amounts=1 offers=0 frame=amount",
        "11-20 12:01:00.000 cashier-text alipay window=602 lines=8 amounts=1 offers=0 frame=amount",
      ].join("\n") + "\n",
    );

    const result = scanMirror({ dir, gapSeconds: 180 });
    expect(result.suspiciousFlows).toHaveLength(1);
    expect(result.suspiciousFlows[0].signals).toContainEqual({
      id: "uncaptured-cashier",
      count: 2,
    });
    expect(formatScanReport(result)).toContain("uncaptured-cashier(2)");
  });
});

describe("capture-logs options", () => {
  it.each([
    [["--bogus"], "Unknown option '--bogus'"],
    [["--since"], "'--since <value>' argument missing"],
    [["--since", ""], "--since requires a value"],
    [["--since", "2026-02-30"], "Invalid --since date (expected YYYY-MM-DD): 2026-02-30"],
  ])("fails scan %j with a clear message", (args, message) => {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/capture-logs.ts", "scan", "--dir", createTempDir(), ...args],
      { encoding: "utf8" },
    );
    expect(result.stderr).toContain(message);
    expect(result.stdout).toBe("");
    expect(result.status).toBe(1);
  }, 30_000);
});
