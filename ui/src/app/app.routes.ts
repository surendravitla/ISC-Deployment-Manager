import { inject } from '@angular/core';
import { CanActivateFn, Router, Routes } from '@angular/router';
import { SessionService } from './session.service';
import { SignInComponent } from './sign-in/sign-in.component';

/** Someone signed out goes to the sign-in page, which brings them back to the page they asked for. */
const signedIn: CanActivateFn = (_route, state) => {
  const s = inject(SessionService);
  if (s.me().signedIn) return true;
  return inject(Router).createUrlTree(['/sign-in'], state.url === '/deployments' ? {} : { queryParams: { to: state.url } });
};

const NAME = 'ISC Deployment Manager';
export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: '/deployments' },
  { path: 'sign-in', component: SignInComponent, title: `Sign in - ${NAME}` },
  { path: 'deployments', canActivate: [signedIn], title: `Deployments - ${NAME}`, loadComponent: () => import('./deployments/deployments.component').then((m) => m.DeploymentsComponent) },
  { path: 'approvals', canActivate: [signedIn], title: `Approvals - ${NAME}`, loadComponent: () => import('./deployments/approvals/approvals.component').then((m) => m.ApprovalsComponent) },
  { path: 'deployment', canActivate: [signedIn], title: `Deployment - ${NAME}`, loadComponent: () => import('./deployments/deployment-detail/deployment-detail.component').then((m) => m.DeploymentDetailComponent) },
  { path: 'deployment-new', canActivate: [signedIn], title: `New deployment - ${NAME}`, loadComponent: () => import('./deployments/deployment-new/deployment-new.component').then((m) => m.DeploymentNewComponent) },
  { path: 'deployment-rename', canActivate: [signedIn], title: `Rename an object - ${NAME}`, loadComponent: () => import('./deployments/deployment-rename/deployment-rename.component').then((m) => m.DeploymentRenameComponent) },
  { path: 'deployment-settings', canActivate: [signedIn], canDeactivate: [(page: { mayLeave(): boolean }) => page.mayLeave()], title: `Settings - ${NAME}`, loadComponent: () => import('./deployments/deployment-settings/deployment-settings.component').then((m) => m.DeploymentSettingsComponent) },
  { path: 'compare', canActivate: [signedIn], title: `Compare - ${NAME}`, loadComponent: () => import('./deployments/compare/compare.component').then((m) => m.CompareComponent) },
  { path: 'credentials', canActivate: [signedIn], title: `Replace a credential - ${NAME}`, loadComponent: () => import('./deployments/credentials/credentials.component').then((m) => m.CredentialsComponent) },
  { path: 'deployment-export', canActivate: [signedIn], title: `Export to Git - ${NAME}`, loadComponent: () => import('./deployments/deployment-export/deployment-export.component').then((m) => m.DeploymentExportComponent) },
  { path: '**', redirectTo: '/deployments' },
];
