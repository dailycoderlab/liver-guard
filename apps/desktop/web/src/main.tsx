import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';
import { lockDownInProduction } from './lib/lockdown';
import { applyTheme, loadTheme } from './lib/theme';

applyTheme(loadTheme());
lockDownInProduction();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
