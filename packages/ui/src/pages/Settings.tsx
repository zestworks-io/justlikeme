import { useEffect, useState } from 'react';
import { THEMES, applyTheme, type Theme } from '../theme';
import { LANG_NAMES, LANG_SETTINGS, setLanguage, t, type LangSetting } from '../i18n';
import { LearningSettings } from '../components/LearningSettings';
import { PromptSettings } from '../components/PromptSettings';
import { About } from '../components/About';
import { Select } from '../components/Select';
import { Row, Switch } from '../components/settings';
import { InlineError, PageHead, Skeleton } from '../components/ui';
import { useConfig } from '../hooks/useConfig';
import type { Status } from '../types';

export type SettingsSection = 'general' | 'learning' | 'prompts' | 'about';

const themeLabel = (x: Theme) => ({ system: t('System'), light: t('Light'), dark: t('Dark') })[x];
/** Each language is named in itself, so it can be found whatever language the app is in. */
const languageLabel = (x: LangSetting) => (x === 'system' ? t('System') : LANG_NAMES[x]);

/**
 * App-wide settings: how the app looks and starts, and how JustLikeMe learns (LearningSettings). Your agents have a
 * page of their own (pages/Agents.tsx).
 */
export function Settings({ section: initial = 'general', status = null, refreshStatus = () => {} }: { section?: SettingsSection; status?: Status | null; refreshStatus?: () => void } = {}) {
  const { cfg, error, put } = useConfig();
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [section, setSection] = useState<SettingsSection>(initial);
  useEffect(() => {
    window.__JLM__?.getAutostart?.().then(setAutostart, () => {});
  }, []);

  if (!cfg) return <main className="page"><PageHead title={t('Settings')} />{error ? <InlineError>{error}</InlineError> : <Skeleton rows={4} label={t('Loading settings…')} />}</main>;

  const theme: Theme = cfg.ui?.theme ?? 'system';
  const language: LangSetting = cfg.ui?.language ?? 'system';
  const sections: { id: SettingsSection; title: string; sub: string }[] = [
    { id: 'general', title: t('General'), sub: t('How the app looks and when it runs.') },
    { id: 'learning', title: t('Learning'), sub: t('What JustLikeMe reads, how often it learns, and whether you review what it finds.') },
    { id: 'prompts', title: t('Prompts'), sub: '' },
    { id: 'about', title: t('About'), sub: t('Which version you have, its license, and where to get help.') },
  ];
  const current = sections.find((x) => x.id === section)!;
  return (
    <main className="page wide">
      <PageHead title={t('Settings')} sub={section === 'prompts' ? t('Prompts are saved when you press Save.') : t('Changes save as you make them.')} />
      {error ? <p className="callout red" role="alert"><span>{error}</span></p> : null}
      <div className="settings">
        <nav className="set-nav" aria-label={t('Settings sections')}>
          {sections.map((x) => (
            <button key={x.id} type="button" className={x.id === section ? 'on' : ''} aria-current={x.id === section ? 'page' : undefined} onClick={() => setSection(x.id)}>
              {x.title}
            </button>
          ))}
        </nav>
        <div className="form set-body">
          {/* Prompts heads its own two levels: the list, and the prompt that is open. */}
          {section === 'prompts' ? null : (
            <div className="set-head">
              <h2>{current.title}</h2>
              <p className="help">{current.sub}</p>
            </div>
          )}
          {section === 'general' ? (
            <div className="set-card">
              <div className="set-row">
                <div className="set-text">
                  <span className="set-label" id="theme-label">{t('Theme')}</span>
                  <span className="help">{t("System follows your computer's light or dark mode. Changes apply right away.")}</span>
                </div>
                <div className="set-control">
                  <div className="segmented" role="radiogroup" aria-labelledby="theme-label">
                    {THEMES.map((x) => (
                      <label key={x} className={theme === x ? 'on' : ''}>
                        <input type="radio" name="theme" checked={theme === x} onChange={() => (applyTheme(x), void put({ ui: { theme: x } }, (c) => ({ ...c, ui: { ...c.ui, theme: x } })))} />
                        {themeLabel(x)}
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <div className="set-row">
                <div className="set-text">
                  <span className="set-label" id="language-label">{t('Language')}</span>
                  <span className="help">{t("For the app's own screens. Rules stay in the language they were written in.")}</span>
                </div>
                <div className="set-control">
                  <Select id="set-language" labelledBy="language-label" value={language} options={LANG_SETTINGS.map((x) => [x, languageLabel(x)] as const)} onChange={(x) => { setLanguage(x); void put({ ui: { language: x } }, (c) => ({ ...c, ui: { ...c.ui, language: x } })); }} />
                </div>
              </div>
              {window.__JLM__?.desktop && autostart !== null ? (
                <Row id="set-autostart" label={t('Open JustLikeMe when I log in')}>
                  <Switch
                    id="set-autostart"
                    checked={autostart}
                    onChange={async (e) => {
                      await window.__JLM__?.setAutostart?.(e.target.checked);
                      setAutostart(e.target.checked);
                    }}
                  />
                </Row>
            ) : null}
          </div>
          ) : null}

          {section === 'about' ? <About /> : null}

          {section === 'prompts' ? <PromptSettings onDone={refreshStatus} /> : null}

          {section === 'learning' ? <LearningSettings cfg={cfg} put={put} status={status} refreshStatus={refreshStatus} /> : null}

        </div>
      </div>
    </main>
  );
}
