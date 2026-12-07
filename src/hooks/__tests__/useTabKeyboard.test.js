import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import useTabKeyboard, { nextTabIndex } from '../useTabKeyboard';

// P13 — WAI-ARIA tabs keyboard pattern, shared by the Director's View and the Products page.

describe('nextTabIndex', () => {
  test('ArrowRight moves on, and wraps from the last tab to the first', () => {
    expect(nextTabIndex('ArrowRight', 0, 3)).toBe(1);
    expect(nextTabIndex('ArrowRight', 2, 3)).toBe(0);
  });
  test('ArrowLeft moves back, and wraps from the first tab to the last', () => {
    expect(nextTabIndex('ArrowLeft', 1, 3)).toBe(0);
    expect(nextTabIndex('ArrowLeft', 0, 3)).toBe(2);
  });
  test('Home / End go to the first / last tab', () => {
    expect(nextTabIndex('Home', 2, 3)).toBe(0);
    expect(nextTabIndex('End', 0, 3)).toBe(2);
  });
  test('any other key is not ours (null), and an empty strip goes nowhere', () => {
    expect(nextTabIndex('Enter', 0, 3)).toBeNull();
    expect(nextTabIndex('ArrowDown', 0, 3)).toBeNull();
    expect(nextTabIndex('ArrowRight', 0, 0)).toBeNull();
  });
});

function Strip({ keys = ['a', 'b', 'c'], activation, initial = 'a' }) {
  const [selected, setSelected] = useState(initial);
  const { getTabProps } = useTabKeyboard({ keys, selected, onSelect: setSelected, idPrefix: 't', activation });
  return (
    <>
      <div role="tablist" aria-label="Test">
        {keys.map((k) => <button key={k} {...getTabProps(k)}>{k.toUpperCase()}</button>)}
      </div>
      <div role="tabpanel" id={`t-panel-${selected}`} aria-labelledby={`t-tab-${selected}`}>panel {selected}</div>
    </>
  );
}
const tab = (name) => screen.getByRole('tab', { name });

describe('useTabKeyboard', () => {
  test('ARIA wiring: ids, aria-selected, aria-controls points at the rendered panel', () => {
    render(<Strip />);
    expect(tab('A')).toHaveAttribute('id', 't-tab-a');
    expect(tab('A')).toHaveAttribute('aria-selected', 'true');
    expect(tab('B')).toHaveAttribute('aria-selected', 'false');
    expect(tab('A')).toHaveAttribute('aria-controls', 't-panel-a');
    expect(screen.getByRole('tabpanel', { name: 'A' })).toBeInTheDocument();
  });

  test('roving tabindex: only the selected tab is in the Tab order', () => {
    render(<Strip initial="b" />);
    expect(tab('A')).toHaveAttribute('tabindex', '-1');
    expect(tab('B')).toHaveAttribute('tabindex', '0');
    expect(tab('C')).toHaveAttribute('tabindex', '-1');
  });

  test('manual (default): arrows move focus only; Enter selects the focused tab', async () => {
    const user = userEvent.setup();
    render(<Strip />);
    tab('A').focus();
    fireEvent.keyDown(tab('A'), { key: 'ArrowRight' });
    expect(tab('B')).toHaveFocus();
    expect(tab('A')).toHaveAttribute('aria-selected', 'true'); // not yet activated
    await user.keyboard('{Enter}');
    expect(tab('B')).toHaveAttribute('aria-selected', 'true');
    expect(tab('B')).toHaveAttribute('tabindex', '0');
    expect(tab('A')).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('panel b');
  });

  test('manual: Space selects too', async () => {
    const user = userEvent.setup();
    render(<Strip />);
    tab('A').focus();
    fireEvent.keyDown(tab('A'), { key: 'End' });
    expect(tab('C')).toHaveFocus();
    await user.keyboard(' ');
    expect(tab('C')).toHaveAttribute('aria-selected', 'true');
  });

  test('ArrowRight from the last tab wraps to the first; ArrowLeft from the first wraps to the last', () => {
    render(<Strip initial="c" />);
    tab('C').focus();
    fireEvent.keyDown(tab('C'), { key: 'ArrowRight' });
    expect(tab('A')).toHaveFocus();
    fireEvent.keyDown(tab('A'), { key: 'ArrowLeft' });
    expect(tab('C')).toHaveFocus();
  });

  test('Home / End move focus to the first / last tab', () => {
    render(<Strip initial="b" />);
    tab('B').focus();
    fireEvent.keyDown(tab('B'), { key: 'End' });
    expect(tab('C')).toHaveFocus();
    fireEvent.keyDown(tab('C'), { key: 'Home' });
    expect(tab('A')).toHaveFocus();
  });

  test('automatic: moving focus selects the tab', () => {
    render(<Strip activation="automatic" />);
    tab('A').focus();
    fireEvent.keyDown(tab('A'), { key: 'ArrowLeft' });
    expect(tab('C')).toHaveFocus();
    expect(tab('C')).toHaveAttribute('aria-selected', 'true');
    expect(tab('C')).toHaveAttribute('tabindex', '0');
  });

  test('only the tabs actually rendered are cycled (a hidden tab is skipped)', () => {
    render(<Strip keys={['a', 'b']} />);
    tab('A').focus();
    fireEvent.keyDown(tab('A'), { key: 'ArrowRight' });
    expect(tab('B')).toHaveFocus();
    fireEvent.keyDown(tab('B'), { key: 'ArrowRight' });
    expect(tab('A')).toHaveFocus();
    fireEvent.keyDown(tab('A'), { key: 'End' });
    expect(tab('B')).toHaveFocus();
  });

  test('other keys are left alone (no preventDefault, focus stays)', () => {
    render(<Strip />);
    tab('A').focus();
    const notCancelled = fireEvent.keyDown(tab('A'), { key: 'ArrowDown' });
    expect(notCancelled).toBe(true);
    expect(tab('A')).toHaveFocus();
  });

  test('browser shortcuts are left alone: Alt+ArrowLeft (Back) and Meta+ArrowRight are not prevented and do not move focus', () => {
    render(<Strip initial="b" />);
    tab('B').focus();
    expect(fireEvent.keyDown(tab('B'), { key: 'ArrowLeft', altKey: true })).toBe(true);
    expect(tab('B')).toHaveFocus();
    expect(fireEvent.keyDown(tab('B'), { key: 'ArrowRight', metaKey: true })).toBe(true);
    expect(tab('B')).toHaveFocus();
    expect(fireEvent.keyDown(tab('B'), { key: 'Home', ctrlKey: true })).toBe(true);
    expect(tab('B')).toHaveFocus();
  });

  test('a selected key not in the list still leaves one tab reachable by Tab', () => {
    render(<Strip initial="zzz" />);
    expect(tab('A')).toHaveAttribute('tabindex', '0');
    expect(tab('B')).toHaveAttribute('tabindex', '-1');
  });
});
