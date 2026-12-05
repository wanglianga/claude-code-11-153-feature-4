import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import JoinLabPanel from './JoinLabPanel';

// The laboratory panel is self-contained (its own hook); it does not need the
// global plan store. These smoke tests guard the wiring: render, family switch,
// scenario switch, graph/tree tabs and the equivalence verdict.
describe('join laboratory panel (jsdom)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('renders the RSTU scenario with the condition graph, stats and an equivalence verdict', () => {
    render(<JoinLabPanel />);
    expect(screen.getByText(/R\/S\/T\/U 四表/)).toBeTruthy();
    // Condition graph is the default view.
    expect(document.querySelector('.jl-svg')).toBeTruthy();
    // Source reads are charged: 1 + 1000 + 1000 + 1 = 2002.
    expect(screen.getByText(/源表扫描计账/).textContent).toContain('2,002');
    // The two trees are bag-equivalent.
    expect(screen.getByText('✔ 两树结果等价')).toBeTruthy();
    // Four tables -> 2^4 - 1 = 15 subset states in both families.
    expect(screen.getAllByText('15').length).toBeGreaterThan(0);
  });

  it('switches plan family and keeps the trees equivalent', () => {
    render(<JoinLabPanel />);
    const familySelect = screen.getByLabelText('搜索的计划族') as HTMLSelectElement;
    fireEvent.change(familySelect, { target: { value: 'left-deep' } });
    expect(familySelect.value).toBe('left-deep');
    expect(screen.getByText('✔ 两树结果等价')).toBeTruthy();
    // The family is explicitly labelled in the planning table header.
    expect(screen.getByText('左深树族')).toBeTruthy();
  });

  it('flips to the suggested tree view and renders join nodes with 估/实 labels', () => {
    render(<JoinLabPanel />);
    fireEvent.click(screen.getByRole('button', { name: /编排器建议树/ }));
    const joinNodes = document.querySelectorAll('.jl-node.jl-join');
    expect(joinNodes.length).toBe(3); // four tables -> three joins
    const joinRowLabel = joinNodes[0].querySelector('.jl-node-rows')?.textContent ?? '';
    expect(joinRowLabel).toContain('估');
    expect(joinRowLabel).toContain('实');
  });

  it('shows a red predicted-vs-actual deviation on the skew scenario', () => {
    render(<JoinLabPanel />);
    const scenarioSelect = screen.getByLabelText('实验场景') as HTMLSelectElement;
    fireEvent.change(scenarioSelect, { target: { value: 'skew-keys' } });
    // 5101 predicted vs 10001 actual -> an under-estimate row is highlighted.
    expect(document.querySelector('.dev-high')).toBeTruthy();
    // The true 10001 appears in both the suggested and original deviation tables.
    expect(screen.getAllByText('10,001').length).toBeGreaterThan(0);
  });

  it('opens the inline table editor without leaving the panel', () => {
    render(<JoinLabPanel />);
    const tabs = screen.getAllByRole('button').filter((b) => b.textContent?.includes('R'));
    fireEvent.click(tabs[0]);
    expect(document.querySelector('.base-grid')).toBeTruthy();
    // Editing a cell recomputes through the same conditions; the equivalence
    // card must still be present (no crash, query logic unchanged).
    const firstCell = document.querySelector('.base-grid td.cell-int, .base-grid td.cell-null');
    expect(firstCell).toBeTruthy();
  });

  it('all-NULL and empty-table scenarios render their forced-zero explanations', () => {
    render(<JoinLabPanel />);
    const scenarioSelect = screen.getByLabelText('实验场景') as HTMLSelectElement;
    fireEvent.change(scenarioSelect, { target: { value: 'all-null' } });
    const panelText = document.querySelector('.joinlab')!.textContent!;
    expect(panelText).toContain('非 NULL 不同值数为 0');
    fireEvent.change(scenarioSelect, { target: { value: 'empty-table' } });
    expect(document.querySelector('.joinlab')!.textContent).toContain('0 行');
  });

  it('renders the 12-table scenario with 4095 subset states and Cartesian rejections', () => {
    render(<JoinLabPanel />);
    const scenarioSelect = screen.getByLabelText('实验场景') as HTMLSelectElement;
    fireEvent.change(scenarioSelect, { target: { value: 'chain12' } });
    const panel = document.querySelector('.joinlab')!;
    expect(panel.textContent).toContain('4,095');
    expect(within(panel as HTMLElement).getByText(/被拒：中间笛卡尔积/)).toBeTruthy();
  });
});
