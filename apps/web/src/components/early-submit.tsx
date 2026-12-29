import { FormsReady } from './FormsReady';

export { FormsReady };

/**
 * Someone who presses Enter before the page has come alive (ADR-0073). Without this the browser sends
 * the form by itself: what was typed is lost and, with a form without `method="post"`, ends up in the
 * address. It runs before anything else on the page, keeps that one submit and gives it back when the
 * page is ready (FormsReady). Search forms with an address of their own are left to the browser.
 */
export const EARLY_SUBMIT = `(function () {
  var held = null;
  function hold(e) {
    var f = e.target;
    if (f.hasAttribute('action') || f.getAttribute('method') !== 'post') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    held = [f, e.submitter];
  }
  document.addEventListener('submit', hold, true);
  window.__kantoraFormsReady = function () {
    document.removeEventListener('submit', hold, true);
    if (held && held[0].isConnected) held[0].requestSubmit(held[1]);
    held = null;
  };
})();`;
