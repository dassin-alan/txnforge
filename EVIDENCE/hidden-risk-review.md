# Hidden Risk Review — 主动构造隐藏风险反例

本文档记录在正式打包前主动构造的 26 项隐藏风险反例测试。每项均在
`tests/hidden-risk.test.ts` 中实现为独立测试用例（HR-01 ~ HR-26，另有
HR-extra 补充用例），并通过 `npx vitest run tests/hidden-risk.test.ts` 实际执行。

执行时间：2026-08-13
执行结果：全部 PASS，无遗留失败。

| # | 项目 | Setup | Expected | Actual | 结果 | 修复记录 |
|---|---|---|---|---|---|---|
| 1 | failed command duplicate | 事务提交成功后，用同一 commandId 再次 commit（应失败）；第三次相同 commandId 再提交 | 第二次与第三次返回第一次的失败结果，clock 不变 | 两次返回完全相同的 `TX_NOT_ACTIVE` 失败对象，logicalClock 保持 1 | PASS | 无需修复 |
| 2 | commit duplicate after recovery | commit(commandId=hr02-cmd) 成功 → crash → restore → 再次提交同一 commandId | 返回原始 commitTs，不新增 Version / WAL / Clock | 重放返回与第一次完全一致，x 版本数 1，clock 1 | PASS | 无需修复 |
| 3 | same key SI conflict | 两个 SI 事务并发写同一 key | 恰好一个成功、一个 WRITE_CONFLICT，最终值为先提交者 | 一个成功一个 WRITE_CONFLICT，x='1' | PASS | 无需修复 |
| 4 | delete/write conflict | T1 删 x，T2 写 x，T1 先提交 | T2 提交必须 WRITE_CONFLICT，x 为 tombstone | T2 WRITE_CONFLICT，latest.deleted=true | PASS | 无需修复 |
| 5 | read absent → concurrent insert | Serializable T1 读到 x 不存在；T2 插入 x 并提交；T1 提交 | T1 必须 READ_CONFLICT | READ_CONFLICT | PASS | 无需修复 |
| 6 | serializable write skew | 双 Serializable 事务读双医生各自关一位 | 恰好一个提交、另一个 READ_CONFLICT，绝不 off/off | 一个成功一个 READ_CONFLICT，最终 off/on | PASS | 无需修复 |
| 7 | prefix phantom insert | T1 Serializable scan "order/"；T2 插入 order/2 提交；T1 提交 | PHANTOM_CONFLICT | PHANTOM_CONFLICT | PASS | 无需修复 |
| 8 | prefix phantom delete | T1 Serializable scan；T2 删除 order/2 提交；T1 提交 | PHANTOM_CONFLICT | PHANTOM_CONFLICT | PASS | 无需修复 |
| 9 | read-your-write after delete | 同事务 set→get→delete→get | get 依次返回 '1' 与 null；提交后为 tombstone | 依次 '1' 与 null，提交后 deleted=true | PASS | 无需修复 |
| 10 | scan merges own write | T1 scan 前缀，自己 set 了同前缀新 key | scan 结果包含自己的 pending 写入 | 结果含 user/2=new | PASS | 无需修复 |
| 11 | scan excludes own tombstone | T1 删除某 key 后 scan | scan 不包含已删 key | 结果为空数组 | PASS | 无需修复 |
| 12 | crash between TX_WRITE and TX_COMMIT | WAL 已含 TX_WRITE 无 TX_COMMIT，crash+restore | 数据全部不存在 | x 不存在 | PASS | 无需修复 |
| 13 | two-key partial WAL transaction | 双 key 写入未 commit，crash+restore | a、b 都不出现（原子性） | 均不存在 | PASS | 无需修复 |
| 14 | WAL checksum corruption | 篡改 TX_WRITE payload | verifyWalChecksum=false | false | PASS | 无需修复 |
| 15 | WAL sequence gap | 从导出文件删除一条 WAL 记录后 import | import 失败 | VALIDATION 失败（gap） | PASS | 无需修复 |
| 16 | real snapshot + tail without WAL prefix | 20 事务(120 记录) → 保留最新 snapshot + tail 恢复 | source=snapshot 且状态与 crash 前完全一致 | recoverySource='snapshot'，versionStore 完全一致 | PASS | 无需修复 |
| 17 | corrupt newest snapshot | 破坏最新 snapshot checksum 后 restore | 回退上一合法 snapshot | baseSnapshotIndex=n-2，状态正确 | PASS | 无需修复 |
| 18 | corrupt all snapshots | 破坏全部 snapshot 后 restore | full WAL replay，状态一致 | source='wal-replay'，store 与 crash 前一致 | PASS | 无需修复 |
| 19 | snapshot processedCommandIds | checkpoint 后检查 snapshot 内容 | snapshot 包含 processedCommands | 提交与 set 的 commandId 均在 | PASS | 无需修复 |
| 20 | active old reader + vacuum | 老读者 startTs=6，随后 v7 提交，vacuum | 老读者仍读 v6 | 读 v6，v6 版本被保留 | PASS | 无需修复 |
| 21 | two active readers different startTs | 早读者@1、晚读者@2，v3 提交后 vacuum | 各自快照可读 | early=v1、late=v2 | PASS | 无需修复 |
| 22 | vacuum + crash + replay | vacuum 后 crash+restore | 版本数与 vacuum 后一致 | 一致 | PASS | 无需修复 |
| 23 | export deep clone | 修改导出结果（store/clock/wal/processedCommands） | 引擎不受影响 | 全部不受影响 | PASS | 无需修复 |
| 24 | invalid import does not mutate | 对 live engine 导入非法文件 | 引擎状态逐字节不变 | 不变 | PASS | 无需修复 |
| 25 | same workload twice deterministic | 相同命令序列跑两次 | store/WAL/clock/nextTxId 完全一致 | 一致 | PASS | 无需修复 |
| 26 | 500-transaction deterministic workload | seed=20260813 的 500 事务压力（含冲突/abort/scan）跑两次 | 最终 Version Store Hash / WAL Hash / Metrics 完全一致 | 两次完全一致 | PASS | 无需修复 |

补充用例（HR-extra）：

| 项目 | 结果 |
|---|---|
| 全部隐藏风险操作后 checkEngineInvariants 仍 ok（含 snapshot 恢复后空 WAL 合法状态） | PASS（修复：不变量检查对 snapshot 恢复后 "空 WAL 但 walSequence=快照位置" 的状态放宽为合法） |
| cloneVersionStore 深拷贝无共享引用 | PASS |

修复记录汇总：
1. `src/validation/invariants.ts`：WAL 连续性检查改为"数组内连续 + 空 WAL 时
   walSequence 须等于最新快照 walSequence（无快照则为 0）"，使 snapshot 恢复后的
   合法引擎通过不变量检查（由 HR-extra 用例暴露）。

结论：26 项隐藏风险反例全部通过，无遗留 FAIL。
