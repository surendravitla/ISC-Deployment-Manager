// Sets light or dark before the page is drawn: the person's choice, or the computer's setting.
(function () {
  var choice = null;
  try { choice = localStorage.getItem('iscdm-theme'); } catch (e) { /* no storage: the computer's setting */ }
  var dark = choice ? choice === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
})();
