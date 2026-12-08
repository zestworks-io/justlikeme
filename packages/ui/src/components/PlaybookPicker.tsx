import { t } from '../i18n';
import { playbookList, playbookTitle, type DomainId } from '../types';
import { Select } from './Select';

/** Which playbook a rule or suggestion is filed under, as a chip beside "Applies to" (ScopePicker); it moves the rule when changed. */
export function PlaybookPicker({ value, onChange, disabled }: { value: DomainId; onChange: (d: DomainId) => void; disabled?: boolean }) {
  // A playbook deleted since is still shown (Select keeps a value it doesn't list), so the field never claims a wrong one.
  const list = playbookList().map((p) => [p.id, playbookTitle(p.id)] as const);
  return (
    <span className="playbook-pick" title={t('Move to another playbook')}>
      <Select label={t('Playbook')} value={value} disabled={disabled} onChange={onChange} options={list.some(([id]) => id === value) ? list : [[value, playbookTitle(value)] as const, ...list]} />
    </span>
  );
}
