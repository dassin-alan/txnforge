import { IsolationComparison } from './IsolationComparison.tsx'
import type { ScenarioOutcome, ScenarioDefinition } from '../core/index.ts'

interface ScenarioPanelProps {
  scenarios: ScenarioDefinition[]
  outcome: ScenarioOutcome | null
  onLoad: (id: number) => void
}

export function ScenarioPanel(props: ScenarioPanelProps) {
  const { scenarios, outcome, onLoad } = props
  return (
    <div className="panel scenario-panel" data-testid="scenario-panel">
      <div className="panel-title">Scenarios</div>
      <div className="scenario-buttons">
        {scenarios.map((scenario) => (
          <button
            key={scenario.id}
            className={`btn scenario-btn ${outcome?.id === scenario.id ? (outcome.pass ? 'scenario-pass' : 'scenario-fail') : ''}`}
            data-testid={`scenario-${scenario.id}`}
            onClick={() => onLoad(scenario.id)}
            aria-label={`load scenario ${scenario.id}: ${scenario.name}`}
          >
            {scenario.id}. {scenario.name}
          </button>
        ))}
      </div>
      <IsolationComparison />
      <div className="scenario-result" data-testid="scenario-result">
        {outcome ? (
          <>
            <div className={`scenario-verdict ${outcome.pass ? 'status-committed' : 'status-aborted'}`} data-testid="scenario-verdict">
              {outcome.pass ? 'PASS' : 'FAIL'} — {outcome.name}
            </div>
            <div className="scenario-summary" data-testid="scenario-summary">{outcome.summary}</div>
            <div className="scenario-actual" data-testid="scenario-actual">
              {outcome.actual.map((line, index) => (
                <div key={index}>{line}</div>
              ))}
            </div>
          </>
        ) : (
          <div className="empty">load a scenario to run it against a fresh engine</div>
        )}
      </div>
    </div>
  )
}
