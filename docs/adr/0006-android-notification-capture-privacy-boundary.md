# Android capture retains only provable structured candidates

Superseded in part by ADR-0011 (2026-11-16): Android no longer has a notification listener, its parsers, CMB capture, or listener health alerts. The candidate, queue, privacy, confirmation and enrichment boundaries below still apply.

Amended by ADR-0014 (2026-11-20): while the user has item recognition switched on, scrubbed text of the order pages around a Taobao or Pinduoduo payment is uploaded with its candidate and sits in the encrypted queue until then. "Raw text is never saved, uploaded, or logged" holds unchanged with the switch off, and for logs and server storage either way.

Android grants notification access at app level, but the production listener accepts only user-enabled Alipay, WeChat, and CMB packages. Alipay v2 reads title, text, bigText, subText, summaryText, infoText, and tickerText in memory, normalizing whitespace and deduplicating fields. One distinct valid CNY amount is still required across all fields. Merchant extraction prioritizes explicit merchant/payee or bracketed context, then paid-to patterns, then paid-at/order-success patterns. Multiple merchants at the highest matching priority remain null; generic Alipay/payment-alert/quick-payment names are excluded. WeChat and CMB retain prior fields and rules: WeChat requires success markers; CMB accepts one transaction amount directly associated with debit, purchase, payment, expense, withdrawal, transfer-out, or bill-payment semantics. Balances are not transaction amounts. Chats, summaries, failures, refunds, income, and incomplete notifications are discarded in callback memory. Raw text is never saved, uploaded, or logged. Devices retain only AES-GCM encrypted structured candidates; the server retains canonical fields and a SHA-256 digest covering participating fields.

Candidates are not posted transactions. The server accepts explicitly registered Alipay v1/v2, WeChat v1, and CMB v1 parser identities. Unknown `parserId + parserVersion` pairs are rejected individually without blocking other events. After validation, categorization, and deduplication, candidates await explicit confirmation unless the user has explicitly enabled automatic posting for that platform and the amount is within the configured cap. Only unique candidates can follow this automatic path; possible and exact duplicates still require review. Duplicates then link existing transactions; overrides bind the current assessment digest. Only Ledger Transaction posts, retaining `notification_capture` provenance. Strict omission is preferred to guessed fields; automatic posting remains bounded by explicit platform authorization and duplicate checks. Payment-app changes may temporarily cause missed captures until parsers are updated from anonymized device samples.

After upload, Android may publish grouped candidate notifications for all three sources. If a merchant is missing, sending a name through system `RemoteInput` explicitly confirms posting; otherwise one-tap confirmation is available. Notifications are private, with lock-screen public versions excluding amount, merchant, and source. Input enters an Android Keystore encrypted action queue bound to the captured user. WorkManager arguments, logs, and notification extras never hold plaintext. Dismissing a notification removes only the reminder, not the server candidate. Without notification permission, the app's Add merchant action uses the same endpoint. The server atomically updates merchant, reclassifies, deduplicates, and posts. Network failures are retryable; switching accounts must never submit an old user's actions as the new user.

Alipay statements may enrich a unique pending candidate or its posted transaction for the same user, amount, currency, and a time difference within five minutes. Amount, currency, and time remain notification facts. Generic system values may adopt statement values directly; user-content conflicts require per-field decisions. Pending candidates retain `notification_capture` provenance; existing transactions append amendments without rewriting origin. Alipay transaction IDs become append-only supplemental evidence. New transactions, amendments, candidate completion, evidence, and import results commit together. Changed target revisions or multiple matches stop automatic enrichment.

Listener disconnection records a generic health error, requests Android rebinding, and schedules a WorkManager check after 30 seconds. Boot schedules the same check only when capture is enabled. Revoked access or persistent disconnection can trigger fixed health alerts without financial or account information, at most once per issue every 12 hours. Reconnection cancels alerts and resets cooldown. Without ordinary notification permission, errors appear only in app settings. Recovery uses no accessibility service, persistent foreground service, overlay, or local plaintext ledger storage.

Devices may retain local counts by source + parserId/version + acceptance/rejection reason, including accepted-without-merchant counts, for current and previous parser versions only. Counts contain no text, amount, merchant, summary, or evidence hash, are never uploaded/exported, and can be reset. Server field origins must explicitly be `parser`, `system_default`, `categorization_rule`, `quick_input`, `manual_edit`, or `bill_enrichment`. Unprovable historical origins migrate to `legacy_unknown`; nonempty fields must never be assumed to be user input.

Deduplication algorithm v2 treats CMB debits and Alipay/WeChat payments with equal amount and currency within five minutes as possible duplicates even if merchant labels differ or are absent. Amount and time alone never authorize automatic merging. The shared review inbox paginates notifications, includes all pending screenshot jobs, and shows recently completed captures with transaction links. Batch confirmation accepts at most 20 reviewed unique candidates with explicit confirmation versions, rechecks current facts in one transaction, and rolls back the entire batch if any item changes or needs review.

## 核对版本和离线重试，2026-12-19

手机、Web 和通知栏用看到的 `confirmationVersion` 作为 `version` 提交编辑、单笔确认和快捷确认。缺省版本按 1 处理。已完成的请求重放原结果。待核对候选版本过期时返回 `409 CAPTURE_CHANGED`。确定重复的关联请求还携带 `linkTransactionId`。目标改变或被作废时要求重新核对。批量确认仍逐笔检查并在同一事务中提交。

模型写回也推进版本。自动入账只接受本次接收过程生成的版本，人工编辑后保留待核对。快捷确认没有改动商户时沿用分类与来源，补商户时也保留人工指定的分类。自动处理结果码与入账或关联在同一事务里写入。

首次接收与重试都返回当前版本和结果码。待核对回执附上当前金额和商户，通知栏显示和确认同一份事实。设备只对已接收的候选和明确来源包不匹配的拒收移除队列记录。其余拒收和缺失的回执移到队尾，随网络恢复或服务重连重试。原有 7 天和 100 条上限保持不变。上传重试不会再次执行自动入账。重新登录或手动同步会替换正在等待退避的上传任务，让新付款能够尽快上传。

先部署服务端，再更新 App。旧客户端提交已变更的候选可能需要更新 App 或使用新版 Web 重新核对。

## 清空队列前先询问，2026-12-30

退出登录、关闭采集和管理员修改自己的密码都会清空本机队列，因为队列只属于当前账号，不能留给下一个账号。清空前 App 显示未上传的条数，用户可以先上传、直接继续或取消。上传沿用当前账号的会话，传完才继续；30 秒没有进展就交还用户选择。询问期间新采集的付款会再问一次。清空和换账号的原生逻辑不变。登录过期后换另一个账号登录时，旧账号的队列仍会直接清空，因为新账号无权上传它。

## 队列读取失败，2026-12-30

读不出加密队列时，只有确定再也读不出的才删除：密钥不存在或已损坏、数据与密钥对不上、内容格式无效。Android 11 及更早的系统在密钥库断开时也会报告密钥不存在，所以那里只凭这一点不删除。其余失败，比如密钥库忙、连不上或读写出错，都保留文件，稍后再读。

这期间有新付款时，旧文件改名留在一旁，新付款照常写入。旧文件读出后并回同一账号的队列，其中的订单页文字不再上传。切换账号或关闭记录时，这些文件一并删除。最后一次写入满 7 天后仍读不出的也删除，那时里面的付款都已过期。上传任务最多为此重试 5 次，之后由新付款、登录或手动同步再次触发。

## 重新登录后收到旧请求的 401，2026-12-31

Flutter 只在请求携带的凭据与当前凭据一致时清除当前登录。Android 上传和快捷确认在账号锁内核对请求发出时的服务地址、账号和凭据。即使同一个账号重新登录，旧请求的 401 也不能暂停新会话。
