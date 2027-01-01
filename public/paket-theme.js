/* Reuse the app's display preference; checkout state is intentionally unrelated. */
(() => {
  'use strict';
  const choice = document.getElementById('pricingAppearance');
  if (!choice || !window.BORTheme) return;
  choice.value = window.BORTheme.preference;
  choice.addEventListener('change', () => window.BORTheme.set(choice.value));
})();
