# TxnForge

[工程案例与设计取舍](docs/engineering.md) · [项目来源与贡献范围](PROVENANCE.md) · [持续集成记录](https://github.com/dassin-alan/txnforge/actions/workflows/ci.yml)

[English](README.md) · [Architecture](ARCHITECTURE.md) · [Limits](EVIDENCE/known-limitations.md)

在浏览器中并排观察事务版本、冲突与提交结果，比较快照隔离和可串行化校验。

![事务控制台](docs/dashboard-1366x768.png)

## 本地运行

Node.js 24 · npm · http://localhost:5199

~~~sh
npm ci
npm run dev
~~~

## 控制台实验

展开 **Write Skew Lab**，比较同一组读写在两种隔离级别下的结果。改变提交顺序并跳转到冲突步骤，再查看导出的 JSON。控制台里原有的事务保持不变。

1. [快照隔离下，两个事务分别更新不同键，均可提交。](docs/write-skew-si.png)
2. [改用可串行化校验，观察读冲突如何阻止写偏差。](docs/write-skew-serializable.png)
3. [模拟崩溃，检查快照与后续日志重放。](docs/wal-recovery.png)

~~~mermaid
flowchart LR
  Commands --> Transactions --> Validation --> WAL --> Versions
  WAL --> Recovery
  Snapshot --> Recovery
~~~

## 验证

~~~sh
npx playwright install chromium
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run verify:benchmark
~~~

先关闭开发服务器，让测试启动独立实例。基准检查会访问 npm 审计服务，重新运行测试、生成截图并校验本地 ZIP。日志和打包文件保留在本机。

这是本机教学模拟器，实验状态可导出。请勿存入真实业务数据。

## 核心源码位置

| 模块 | 源码 |
|---|---|
| `createTxnForgeEngine` | `src/engine/engine.ts` |
| `beginTransaction` | `src/engine/commands.ts` |
| `readValue` / `scanPrefix` | `src/engine/reads.ts` |
| `setValue` / `deleteValue` | `src/engine/writes.ts` |
| `commitTransaction` / `abortTransaction` | `src/engine/commit.ts` |
| `validateWriteConflicts` | `src/engine/conflicts.ts` |
| `validateSerializableReads` | `src/engine/serializable.ts` |
| `appendWalRecord` | `src/persistence/wal.ts` |
| `verifyWalChecksum` | `src/domain/wal.ts` |
| `replayWal` | `src/persistence/replay.ts` |
| `createEngineSnapshot` | `src/persistence/snapshot.ts` |
| `verifySnapshot` | `src/domain/snapshot.ts` |
| `restoreEngine` / `crashEngine` | `src/persistence/recovery.ts` |
| `vacuumVersions` | `src/persistence/vacuum.ts` |
| `validateTxnForgeFile` | `src/validation/validator.ts` |
| `checkEngineInvariants` | `src/validation/invariants.ts` |
| `exportTxnForgeFile` / `importTxnForgeFile` | `src/persistence/transfer.ts` |
| `selectTxnForgeMetrics` | `src/metrics/selectors.ts` |
| 统一导出 | `src/core/index.ts` |
| 12 Scenarios | `src/scenarios/index.ts` |
| React 工作台 | `src/App.tsx` + `src/components/*` |

核心引擎不依赖 React；Persistence 不依赖 DOM；Validator / Metrics 独立；
无全局 mutable singleton；Core 无 `any`。

## 目录结构

```
src/
├─ domain/        version.ts / transaction.ts / wal.ts / snapshot.ts
├─ engine/        engine.ts / commands.ts / reads.ts / writes.ts /
│                 commit.ts / conflicts.ts / serializable.ts
├─ persistence/   wal.ts / replay.ts / snapshot.ts / recovery.ts /
│                 vacuum.ts / transfer.ts
├─ validation/    validator.ts / invariants.ts
├─ metrics/       selectors.ts
├─ scenarios/     index.ts（12 场景）
├─ components/    React 面板组件
├─ core/          index.ts（核心统一导出）
├─ App.tsx / main.tsx / App.css
tests/            Vitest（136 用例，含 26 项隐藏风险反例 + 确定性压力）
e2e/              Playwright（28 用例 + 10 截图）
scripts/          verify-benchmark / package-submission /
                  fresh-extract-validate / core-exports-check
EVIDENCE/         日志、截图、hidden-risk-review、known-limitations 等
```

## 关键语义速查

- Snapshot Read：取 `commitTs <= snapshotTs` 的最大版本；tombstone 视为不存在。
- SI Commit：First Committer Wins；WW 冲突 → `WRITE_CONFLICT`。
- Serializable Commit：SI 检查 + 读集验证（`READ_CONFLICT`）+ 前缀扫描
  幽灵检测（`PHANTOM_CONFLICT`）；自身写入（writeSet 内 key）不触发自冲突。
- Crash Recovery：最新合法 Snapshot + `walSequence` 之后的 WAL tail 重放；
  最新快照损坏回退上一个；全部损坏则 Full WAL Replay。
- Vacuum：`safeHorizon = min(active.startTs)`（无 active 则为 clock+1）；
  保留 `>= horizon` 全部 + 低于 horizon 的最新一个 + 最新版本。
- Idempotency：所有 mutation 命令以 commandId 缓存结果（成功/失败均缓存），
  相同 commandId 重放返回第一次结果，不产生任何新副作用。

详见 `ARCHITECTURE.md`。

## 来源与许可

OpenCode / DeepSeek V4 Pro · 源自确定性引擎编程实验。仓库保留原始基准包标识。项目代码尚未授予开源许可，第三方依赖遵循各自的许可证。
