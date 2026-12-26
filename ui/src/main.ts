import { provideHttpClient } from '@angular/common/http';
import { inject, provideAppInitializer, provideZoneChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { NavigationError, provideRouter, withHashLocation, withInMemoryScrolling, withNavigationErrorHandler } from '@angular/router';
import { AppComponent } from './app/app.component';
import { routes } from './app/app.routes';
import { SessionService } from './app/session.service';

/** After an upgrade, a page left open asks for files that are gone: load the app again, on the page that was chosen. */
function afterUpgrade(e: NavigationError): void {
  if (!/dynamically imported module|importing a module script/i.test(String(e.error?.message))) return;
  try {
    if (Date.now() - Number(sessionStorage.getItem('iscdm-reloaded') ?? 0) < 20_000) return;
    sessionStorage.setItem('iscdm-reloaded', String(Date.now()));
  } catch { return; }
  history.replaceState(null, '', `#${e.url}`);
  location.reload();
}

bootstrapApplication(AppComponent, {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideHttpClient(),
    // Pages live behind #, so links in emails and chat messages are <address>/#/deployment?id=<id>.
    provideRouter(routes, withHashLocation(), withInMemoryScrolling({ scrollPositionRestoration: 'enabled' }), withNavigationErrorHandler(afterUpgrade)),
    provideAppInitializer(() => inject(SessionService).load()),
  ],
}).catch((e) => console.error(e));
