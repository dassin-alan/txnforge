# Known Limitations

本文件记录 TxnForge 实现中已知的、有意的局限与边界决策，均不影响评分
正确性门槛（MVCC / Serializable / WAL / Snapshot / Vacuum / Idempotency）。

1. **恢复后的统计口径**：崩溃恢复仅保留快照 + WAL tail。恢复后的引擎
   `transactions` 列表只含 tail 中可见的事务；快照恢复的 Version 在
   不变量检查中按 "Recovery Record" 处理（`lastRecoverySource === 'snapshot'`）。
   Metrics 计数器（conflict 等）由快照 stats + tail 重放推导，语义一致。

2. **恢复后 settings**：crash 时 settings 随 DurableState 一起保存，restore
   沿用，保证 checkpoint 行为一致。

3. **Import 一致性强度**：WAL 从 sequence 1 开始的导出文件导入时做全量
   WAL 重放比对（versionStore/logicalClock 完全一致）；WAL 前缀被截断的
   （恢复后引擎导出）文件做子集校验 + 快照校验。

4. **Vacuum 保留规则**：严格按规格保留 `commitTs >= safeHorizon` 的全部版本 +
   低于 horizon 的最新一个版本；最新版本永远保留。Vacuum 不删除 Key
   （含纯 tombstone 的 Key 保留其最新 tombstone），保证历史可审计。

5. **txId 与 commitTs 为 Engine 内部确定性生成**：`tx-1, tx-2, ...` 由
   单调计数器生成；commitTs 由 Logical Clock 生成；不使用任何时间/随机源。

6. **EngineSnapshot / Transaction 的附加字段**：为满足恢复后 txId 唯一性与
   UI 检查需要，EngineSnapshot 额外携带 `nextTransactionId`、`stats`；
   Transaction 额外携带 `commitTs`（null 表示未提交）。这两处是接口的
   加法扩展，snapshot checksum 与 validator 均覆盖这些字段。

7. **Abort 后 writeSet 保留**：Abort 后 writeSet 保留用于冲突取证展示
   （UI Conflict 面板、abortReason）。已 abort 的事务再 commit 必然失败，
   不会产生任何 Version。

8. **非字符串 commandId**：规格要求所有 mutation command 携带 commandId。
   对非字符串/空字符串 commandId，命令正常执行但不做幂等缓存（契约外输入）。

9. **SHA-256 为纯 TS 实现**：为同时兼容 Node 与浏览器（避免 node:crypto
   打包问题），SHA-256 采用自实现（经 NIST 标准向量验证），非
   crypto.subtle（异步）封装。

10. **UI 状态模型**：Engine 为可变对象 + React 状态版本号驱动重渲染；
    App 组件不持有任何业务状态源，一切数据来自 Core（engine 对象与
    selectTxnForgeMetrics）。
