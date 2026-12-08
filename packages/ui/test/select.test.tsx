import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Select } from '../src/components/Select';
import { useHarness } from './harness';

useHarness();

const options = [['30', '30 days'], ['90', '90 days'], ['365', '1 year'], ['0', 'Never']] as const;

describe('Select, the app dropdown', () => {
  it('is a combobox named by its label, showing the choice; clicking opens its own menu and picks', () => {
    const onChange = vi.fn();
    render(<><label htmlFor="keep">Keep for</label><Select id="keep" value="90" options={options} onChange={onChange} /></>);
    const field = screen.getByRole('combobox', { name: 'Keep for' });
    expect(field.textContent).toBe('90 days');
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(field);
    expect(screen.getByRole('option', { name: '90 days' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('option', { name: 'Never' }));
    expect(onChange).toHaveBeenCalledWith('0');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('works from the keyboard: arrows, Home / End, a letter, Enter; Escape closes without a change', () => {
    const onChange = vi.fn();
    render(<Select label="Keep for" value="90" options={options} onChange={onChange} />);
    const field = screen.getByRole('combobox', { name: 'Keep for' });
    const active = () => document.getElementById(field.getAttribute('aria-activedescendant')!)?.textContent;
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(active()).toBe('90 days');
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(active()).toBe('1 year');
    fireEvent.keyDown(field, { key: 'End' });
    expect(active()).toBe('Never');
    fireEvent.keyDown(field, { key: 'Home' });
    expect(active()).toBe('30 days');
    fireEvent.keyDown(field, { key: 'n' });
    expect(active()).toBe('Never');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onChange).not.toHaveBeenCalled();
    expect(field.getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('30');
  });

  it('its menu is named by the label too; clicking the label of an open menu closes it, not closes and reopens', () => {
    render(<><label htmlFor="keep2">Keep for</label><Select id="keep2" value="90" options={options} onChange={() => {}} /></>);
    const field = screen.getByRole('combobox', { name: 'Keep for' });
    fireEvent.click(field);
    expect(screen.getByRole('listbox', { name: 'Keep for' })).toBeTruthy();
    const label = screen.getByText('Keep for');
    fireEvent.mouseDown(label);
    fireEvent.click(label);
    expect(field.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows a value it does not list, rather than claiming another', () => {
    render(<Select label="Playbook" value="gone" options={[['a', 'A']]} onChange={() => {}} />);
    expect(screen.getByRole('combobox', { name: 'Playbook' }).textContent).toBe('gone');
  });
});
