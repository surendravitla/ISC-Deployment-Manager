import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** The app's own line icons, drawn on a 24 by 24 grid. They sit beside words and never stand alone for a meaning. */
const PATHS: Record<string, string> = {
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  plus: 'M12 5v14M5 12h14',
  branch: 'M6 8.5v7M18 11.5c0 3-6 2-6 6M6 3.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M6 15.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M18 6.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5',
  gear: 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  folder: 'M3 6h6l2 2h10v11H3z',
  person: 'M12 4a4 4 0 1 0 0 8a4 4 0 1 0 0-8M4 21c1-4.5 4-6 8-6s7 1.5 8 6',
  people: 'M9 5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7M2.5 20c.8-4 3.2-5.5 6.5-5.500s5.7 1.5 6.5 5.500M16 5.500a3.5 3.5 0 0 1 0 6.500M18 14.800c2 .7 3 2.4 3.5 5.2',
  undo: 'M4 9h11a5 5 0 0 1 0 10H9M8 5L4 9l4 4',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
  arrow: 'M4 12h15M13 6l6 6-6 6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  'check-circle': 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M8 12.500l3 3l5-6',
  circle: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18',
  alert: 'M12 4L2.5 20h19zM12 10v4.500M12 17.500h.01',
  error: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 7.500v5.500M12 16.500h.01',
  info: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 11v5.500M12 7.500h.01',
  clock: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 7v5l3.5 2',
  download: 'M12 4v11M7 11l5 5l5-5M4 20h16',
  upload: 'M12 16V5M7 9l5-5l5 5M4 20h16',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13M15.5 15.500L20 20',
  shield: 'M12 3l7 3v5c0 5-3 8-7 10c-4-2-7-5-7-10V6zM9 12l2 2l4-4',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
  bug: 'M8 9h8v6a4 4 0 0 1-8 0zM9 9a3 3 0 0 1 6 0M4 8l4 2M20 8l-4 2M3 14h5M21 14h-5M5 20l3-3M19 20l-3-3',
  flag: 'M5 21V4h12l-2 4l2 4H5',
  x: 'M6 6l12 12M18 6L6 18',
  sun: 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8M12 2v2.500M12 19.500V22M2 12h2.500M19.5 12H22M5 5l1.7 1.700M17.3 17.300L19 19M19 5l-1.7 1.700M6.7 17.300L5 19',
  moon: 'M20 14.500A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5',
  key: 'M8 11a4 4 0 1 0 0 8a4 4 0 1 0 0-8M11 12l9-9M16 7l3 3',
  block: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M5.7 5.700l12.6 12.6',
  unlink: 'M9 7H7a5 5 0 0 0-1 9.900M15 17h2a5 5 0 0 0 1-9.900M4 4l16 16',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  flow: 'M4 4h6v5H4zM14 15h6v5h-6zM7 9v4h10v2',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6',
  edit: 'M4 20l1-4L16 5l3 3L8 19zM13.5 7.500l3 3',
  down: 'M6 9l6 6l6-6',
  up: 'M6 15l6-6l6 6',
  bookmark: 'M7 3h10v18l-5-4l-5 4z',
  eye: 'M2 12c2.5-4.7 6-7 10-7s7.5 2.3 10 7c-2.5 4.7-6 7-10 7s-7.5-2.3-10-7M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6',
  pause: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M10 9v6M14 9v6',
  compare: 'M4 8h14M14 4l4 4l-4 4M20 16H6M10 12l-4 4l4 4',
  scale: 'M12 4v16M7 20h10M5 7h14M5 7l-3 7h6zM19 7l-3 7h6z',
};

@Component({
  selector: 'app-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<svg aria-hidden="true" [attr.width]="size()" [attr.height]="size()" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path [attr.d]="path()"/></svg>',
  styles: ':host { display: inline-flex; flex: none; }',
})
export class IconComponent {
  readonly name = input.required<string>();
  readonly size = input(16);
  readonly path = computed(() => PATHS[this.name()] ?? PATHS['circle']);
}
