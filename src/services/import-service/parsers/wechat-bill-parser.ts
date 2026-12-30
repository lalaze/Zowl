import { PlatformBillParser } from "@/services/import-service/parsers/platform-bill-parser";

const aliases = {
  type: ["收/支", "Income/Expense", "收支", "交易类型", "Transaction type"],
  amount: ["金额(元)", "Amount(CNY)", "金额", "Amount"],
  transactionTime: ["交易时间", "Transaction time"],
  merchantName: ["交易对方", "Counterparty", "商户名称", "Merchant name", "对方名称", "Counterparty name"],
  description: ["商品", "Item", "商品名称", "Item name", "备注", "Notes"],
  paymentMethod: ["支付方式", "Payment method", "付款方式"],
  platformTransactionId: ["交易单号", "Transaction number", "交易号", "Transaction ID"],
  status: ["当前状态", "Current status", "交易状态", "Transaction status", "状态", "Status"],
  currency: ["币种", "Currency"],
};

export class WechatBillParser extends PlatformBillParser {
  constructor() {
    super({
      source: "wechat",
      aliases,
      headerScores: [
        [aliases.amount, 2],
        [["交易时间", "Transaction time"], 2],
        [["交易单号", "Transaction number"], 4],
        [["当前状态", "Current status"], 2],
        [["支付方式", "Payment method"], 1],
      ],
      marker: /微信支付|微信账单/u,
    });
  }
}
