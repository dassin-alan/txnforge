# ARCHITECTURE

## 1. 总体结构

```
┌────────────────────────────────────────────────────────────┐
│                     React Workbench (src/App.tsx, components)│
│  只读引擎状态 + 调命令；不持有任何业务状态源                  │
└───────────────────────────┬────────────────────────────────┘
                            │ 调用（mutation command + commandId）
┌───────────────────────────▼────────────────────────────────┐
│              Core (src/core/index.ts 统一导出)               │
│  engine/     命令与冲突（reads/writes/commit/commands）      │
│  persistence/ WAL/Snapshot/Recovery/Vacuum/Transfer          │
│  validation/  Validator + Invariants                        │
│  metrics/     selectTxnForgeMetrics                         │
│  scenarios/   12 场景（全部走公开 Core API）                  │
└───────────────────────────┬────────────────────────────────┘
                            │ 纯数据结构
┌───────────────────────────▼────────────────────────────────┐
│              domain/（类型 + 纯函数，无任何 IO）              │
│  version.ts / transaction.ts / wal.ts / snapshot.ts          │
└────────────────────────────────────────────────────────────┘
```

依赖方向：`components → core → engine/persistence/validation/metrics →
domain`。Core 不依赖 React；Persistence 不依赖 DOM；Validator、Metrics 独立；
无循环依赖（persistence → engine 仅用 type-only import）。

## 2. Engine 状态

```ts
interface TxnForgeEngine {
  logicalClock: number              // 单调 commit 时钟（= 最后 commitTs）
  nextTransactionId: number         // tx-1, tx-2, ...
  transactions: Record<string, Transaction>
  versionStore: VersionStore        // Key → ValueVersion[]（按 commitTs 升序）
  wal: WalRecord[]                  // append-only，sequence 严格连续
  walSequence: number               // 最后 WAL sequence（恢复后可能 > wal.length）
  snapshots: EngineSnapshot[]
  processedCommands: Record<string, string>   // commandId → 序列化结果
  settings: { autoCheckpoint: boolean }
  lastRecoverySource: 'fresh'|'snapshot'|'wal-replay'|'import'
  stats: EngineStats                // 冲突/提交/回收计数（随快照持久化）
}
```

确定性与原子性保证：
- commitTs / txId / WAL sequence 全部来自内部计数器；无 Date.now / Math.random。
- Commit 原子性：所有校验在前，version append 与状态切换在后（纯内存，
  无失败点）；写集一次性生效。
- 崩溃语义：active transaction 不入快照；崩溃即丢失；仅 WAL + 快照是
  持久层。

## 3. MVCC 读路径

- `readVisibleVersion(store, key, snapshotTs)`：二分/倒序找 `commitTs <=
  snapshotTs` 最大版本；`deleted === true` 视为不存在。
- Read-Your-Writes：`readValue` 先查 `tx.writeSet`，再查快照；own write 不
  更新 readSet 观察（观察保留快照语义，commit 校验时 writeSet 内 key 跳过，
  由 WW 检查兜底）。
- `scanPrefix`：快照扫描 + RYW 合并（own tombstone 删除条目）→ 自然排序
  （数字段按数值比较：`user/2 < user/10`）；同时更新 `scanSet` 观察
  （own pending 写以 commitTs=0 标记，校验时跳过）。

## 4. Commit 校验链

```
commitTransaction
 ├─ 幂等缓存命中 → 直接返回
 ├─ TX_NOT_FOUND / TX_NOT_ACTIVE
 ├─ SI: validateWriteConflicts（writeSet 每个 key：latest.commitTs > startTs）
 │      → WRITE_CONFLICT（first-committer-wins；delete/insert 同路径）
 ├─ Serializable: validateSerializableReads
 │   ├─ 点读集：latest.commitTs ≠ observedCommitTs → READ_CONFLICT
 │   │         （absent → 并发插入 亦 READ_CONFLICT）
 │   └─ 扫描集：当前 live scan 与观察对比（新 key / 消失 / commitTs 变化）
 │             → PHANTOM_CONFLICT
 ├─ 成功：clock+1 → 原子 append 全部 version → TX_COMMIT（携带 writes 清单）
 └─ 失败：finalizeAbort → TX_ABORT（携带 commandId+result 供恢复重建幂等）
```

Write Skew 正确性：SI 允许双提交（不同 key）；Serializable 下后提交者因
读集观察到对方写（commitTs 变化）而 READ_CONFLICT——测试 SER-27 / E2E-10
验证最终绝不出现 off/off。

## 5. WAL 与持久化

- Record：`{ sequence, type, txId, payload, checksum }`；checksum =
  SHA-256([sequence, type, txId, payload])（不含 checksum 自身）。
- Write-Ahead：set/delete 立即写 TX_WRITE / TX_DELETE；TX_COMMIT 携带
  完整 writes 清单。Replay 只从 TX_COMMIT 应用（TX_WRITE 为先行日志），
  因此多 key 提交天然原子。
- Checkpoint：`walSequence - lastSnapshot.walSequence >= 40` 且刚完成
  持久化命令（commit/vacuum）→ 自动快照。快照 = walSequence + logicalClock
  + versionStore + processedCommands + nextTransactionId + stats + checksum
  （覆盖含 tombstone 的完整 store）。

## 6. Recovery（restoreEngine）

```
输入 DurableState { snapshots, wal, settings }
1. snapshots 按 walSequence 升序；取最后一个 verifySnapshot 通过者为 base
2. base 存在 → 从快照重建（source='snapshot'，保留 base 及更早的合法快照）
   否则    → 空引擎（source='wal-replay'）
3. 重放 sequence > base.walSequence 的 tail；checksum 损坏即截断
4. TX_COMMIT 应用 writes；TX_ABORT/VACUUM 重建 processedCommands/stats；
   nextTransactionId = max(快照值, tail 中最大 tx-N + 1)
5. 恢复后的 engine.wal = tail；walSequence = 快照位置 + tail 长度
```

禁止假快照恢复：测试 HR-16/SN-52 删除 WAL 前缀仅留 tail 后仍须正确恢复
（快照内容 + tail 重放），并有独立用例证明 full-replay 路径仅在快照全坏时
触发。

## 7. Vacuum

```
safeHorizon = min(active.startTs) 或 (无 active: logicalClock + 1)
每 key 保留: commitTs >= horizon 的全部
          + commitTs < horizon 的最新一个（若有）
          + 最新版本（由前两条隐含，另行断言）
写入 VACUUM WAL（携带 safeHorizon），replay 用相同 horizon 重放 → 与
crash 前版本数一致（VAC-64/HR-22 验证）。
```

## 8. Idempotency 与命令缓存

所有 mutation 命令先查 `processedCommands[commandId]`（无论首次成功或失败
都缓存）。失败 commit 也写 TX_ABORT（payload 带 result），因此恢复后
processedCommands 可经 snapshot + WAL 重建（ID-40/HR-02 验证）。

## 9. Validator / Invariants / Metrics

- `validateTxnForgeFile(unknown)`：覆盖 root / schemaVersion / clock /
  nextTxId / versionStore（key 合法、链升序、tombstone 一致）/ transactions
  （枚举、重复 id、readSet/scanSet/writeSet）/ WAL（连续、类型、checksum、
  TX_COMMIT/TX_WRITE payload）/ snapshots（checksum、walSequence）/
  processedCommands / settings；整体 try/catch，unknown 永不抛出。
- `checkEngineInvariants`：版本链、WAL 连续与 checksum、快照 checksum、
  commitTs ≤ clock、active.startTs ≤ clock、version ↔ TX_COMMIT ↔ 有效
  事务（snapshot 恢复源按 Recovery Record 放宽）、clock 单调（stats 非负
  整数）。
- `selectTxnForgeMetrics`：UI 唯一指标来源；integrityStatus 由
  checkEngineInvariants 计算。

## 10. 确定性

- 相同输入操作序列 → 相同 Version Store / WAL / 最终状态（DET-01）。
- 压力测试：xorshift32(seed=20260813)，50 key、500 事务混合
  SI/Serializable × get/set/delete/scan × commit/abort，两次运行
  storeHash / walHash / metrics 签名完全一致。

## 11. UI 设计

- 深色工程控制台；绿色=committed、黄色=active、红色=aborted/conflict、
  蓝色=snapshot/recovery。
- 布局：Header（Clock/Integrity/WAL/Keys chips）→ Toolbar（Crash/Restore/
  Vacuum/Snapshot/Export/Import/Reset）→ 主区三列（Tx Manager / Version
  Inspector / Metrics+Snapshots+Transfer）→ 底部四列（WAL Timeline /
  Conflicts / Tx Timeline / Scenarios）。
- 响应式 1366×768 与 1920×1080（E2E-26/27 断言无横向溢出）。
- 所有交互走真实 Core 命令；数据展示全部来自 engine 状态与
  selectTxnForgeMetrics；无静态假数据路径。
