import { inject } from '@angular/core';
import { CanActivateFn, Router, Routes } from '@angular/router';
import { SessionService } from './session.service';
import { SignInComponent } from './sign-in/sign-in.component';

/** Someone signed out goes to the sign-in page, which brings them back to the page they asked for. */
const signedIn: CanActivateFn = (_route, state) => {
  const s = inject(SessionService);
  if (s.me().signedIn || s.me().demo) return true;
  return inject(Router).createUrlTree(['/sign-in'], state.url === '/deployments' ? {} : { queryParams: { to: state.url } });
};

const NAME = 'ISC Deployment Manager';
export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: () => (inject(SessionService).me().demo ? '/sign-in' : '/deployments') },
  { path: 'sign-in', component: SignInComponent, title: `Sign in - ${NAME}` },
  { path: 'deployments', canActivate: [signedIn], title: `Deployments - ${NAME}`, loadComponent: () => import('./deployments/deployments.component').then((m) => m.DeploymentsComponent) },
  { path: 'deployment', canActivate: [signedIn], title: `Deployment - ${NAME}`, loadComponent: () => import('./deployments/deployment-detail/deployment-detail.component').then((m) => m.DeploymentDetailComponent) },
  { path: 'deployment-new', canActivate: [signedIn], title: `New deployment - ${NAME}`, loadComponent: () => import('./deployments/deployment-new/deployment-new.component').then((m) => m.DeploymentNewComponent) },
  { path: 'deployment-settings', canActivate: [signedIn], title: `Settings - ${NAME}`, loadComponent: () => import('./deployments/deployment-settings/deployment-settings.component').then((m) => m.DeploymentSettingsComponent) },
  { path: 'deployment-export', canActivate: [signedIn], title: `Export to Git - ${NAME}`, loadComponent: () => import('./deployments/deployment-export/deployment-export.component').then((m) => m.DeploymentExportComponent) },
  { path: '**', redirectTo: '/deployments' },
];
