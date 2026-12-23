import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import '@fontsource-variable/onest'; // matn (tokens.ts: FONT_FAMILY)
import '@fontsource-variable/unbounded'; // logodagi brend shrifti: sarlavha, raqam, tugma (FONT_FAMILY_DISPLAY)
import '@fontsource-variable/jetbrains-mono'; // taymer va pul (tokens.ts: FONT_FAMILY_MONO)
import './i18n';
import './index.css';
import './offline/install';
import App from './App';
import { BrandIntroHost } from './components/brand/BrandIntro';
import AppUpdates from './components/ui/AppUpdates';
import ErrorBoundary from './components/ErrorBoundary';
import { TickerProvider } from './components/ui';
import { AppSettingsProvider } from './context/AppSettingsContext';
import { AuthProvider } from './context/AuthContext';
import { ConnectionProvider } from './context/ConnectionContext';
import { registerServiceWorker } from './offline/register-sw';
import { isAndroidShell } from './utils/appShell';

// Android ilova qobig'i — sayt emas, dastur: index.css dagi .is-android-app
// matnni uzoq bosib belgilash va bosish chaqnashini o'chiradi
if (isAndroidShell()) document.documentElement.classList.add('is-android-app');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <AppSettingsProvider>
          <AuthProvider>
            {/* Ulanish holati AuthProvider ICHIDA: navbat foydalanuvchi
                doirasi bilan chegaralanadi (boshqa hisobga yuborilmaydi) */}
            <ConnectionProvider>
              <TickerProvider>
                <App />
                {/* Dastur yangilanishi (Windows/Android) — istalgan sahifada va rolda,
                    tizimga kirmasdan ham (AppUpdates izohiga qarang) */}
                <AppUpdates />
                {/* Brend intro'si — butun ilova ustida, o'zi qaror qiladi va o'zi yopiladi */}
                <BrandIntroHost />
              </TickerProvider>
            </ConnectionProvider>
          </AuthProvider>
        </AppSettingsProvider>
      </BrowserRouter>
    </ErrorBoundary>
  </React.StrictMode>,
);

// Oflayn qobiq — internet yo'q bo'lsa ham ilova ochilishi uchun.
// Dev rejimida va Electron (file://) da o'tkazib yuboriladi.
registerServiceWorker();
