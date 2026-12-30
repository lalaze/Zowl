import { firstValueByAliases } from "@/services/import-service/parsers/helpers";
import { PlatformBillParser } from "@/services/import-service/parsers/platform-bill-parser";
import type { CanonicalImportField } from "@/services/import-service/types";

const aliases = {
  type: ["收/支", "Income/Expense", "收支", "类型", "Type"],
  amount: ["金额（元）", "Amount (CNY)", "订单金额（元）", "Order amount (CNY)", "金额", "Amount"],
  transactionTime: ["付款时间", "Payment time", "交易时间", "Transaction time", "交易创建时间", "Transaction creation time"],
  merchantName: ["交易对方", "Counterparty", "对方名称", "Counterparty name", "商家名称", "Merchant name"],
  description: ["商品名称", "Item name", "商品说明", "Item description", "备注", "Notes"],
  paymentMethod: ["付款方式", "Payment method", "支付方式", "收/付款方式"],
  platformTransactionId: ["支付宝交易号", "Alipay transaction ID", "交易号", "Transaction ID", "交易订单号"],
  status: ["交易状态", "Transaction status", "状态", "Status"],
  currency: ["币种", "Currency"],
};

export class AlipayBillParser extends PlatformBillParser {
  constructor() {
    super({
      source: "alipay",
      aliases,
      headerScores: [
        [aliases.amount, 2],
        [aliases.transactionTime, 2],
        [["支付宝交易号", "Alipay transaction ID"], 4],
        [["收/支", "Income/Expense"], 2],
        [aliases.merchantName, 1],
      ],
      marker: /支付宝/u,
    });
  }

  /** An unpaid row leaves the payment time empty, so the next time column fills in. */
  protected value(record: Record<string, string>, field: CanonicalImportField) {
    return field === "transactionTime"
      ? firstValueByAliases(record, aliases.transactionTime)
      : super.value(record, field);
  }
}
