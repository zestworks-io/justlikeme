import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initConnection } from './api';
import { ErrorBoundary } from './components/ui';
import { applyTheme, cachedTheme } from './theme';
import { cachedLanguage, currentLang, loadLanguage, setLanguage } from './i18n';

// Before the first paint, so a chosen theme never flashes the other one.
applyTheme(cachedTheme());
setLanguage(cachedLanguage());
initConnection();
const start = () => createRoot(document.getElementById('root')!).render(<ErrorBoundary whole><App /></ErrorBoundary>);
// In another language its dictionary (its own chunk) arrives before the first paint, so English never flashes.
if (currentLang() !== 'en') void loadLanguage().then(start, start);
else start();
