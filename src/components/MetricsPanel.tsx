import type { TxnForgeMetrics } from '../core/index.ts'

export function MetricsPanel({ metrics }: { metrics: TxnForgeMetrics }) {
  const rows: Array<[string, string | number]> = [
    ['logicalClock', metrics.logicalClock],
    ['keyCount', metrics.keyCount],
    ['liveKeyCount', metrics.liveKeyCount],
    ['tombstoneCount', metrics.tombstoneCount],
    ['totalVersionCount', metrics.totalVersionCount],
    ['activeTransactionCount', metrics.activeTransactionCount],
    ['committedCount', metrics.committedCount],
    ['abortedCount', metrics.abortedCount],
    ['siTransactionCount', metrics.siTransactionCount],
    ['serializableTransactionCount', metrics.serializableTransactionCount],
    ['writeConflictCount', metrics.writeConflictCount],
    ['readConflictCount', metrics.readConflictCount],
    ['phantomConflictCount', metrics.phantomConflictCount],
    ['walRecordCount', metrics.walRecordCount],
    ['snapshotCount', metrics.snapshotCount],
    ['vacuumCount', metrics.vacuumCount],
    ['versionsReclaimed', metrics.versionsReclaimed],
    ['lastRecoverySource', metrics.lastRecoverySource],
    ['processedCommandCount', metrics.processedCommandCount],
    ['integrityStatus', metrics.integrityStatus],
  ]
  return (
    <div className="panel metrics-panel" data-testid="metrics-panel">
      <div className="panel-title">Metrics</div>
      <table className="table">
        <tbody>
          {rows.map(([name, value]) => (
            <tr key={name}>
              <td className="metric-name">{name}</td>
              <td className="metric-value" data-testid={`metric-${name}`}>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
