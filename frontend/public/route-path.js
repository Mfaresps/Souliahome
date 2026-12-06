/* Real addresses: /after-sales instead of /#after-sales (Dec 6, 2026).
 *
 * The app still SPEAKS the hash notation internally ('#after-sales/case/12'): every screen pushes it and
 * reads it. This file, loaded first in <head>, is the only place that knows the address bar holds a path:
 *   • history.pushState / replaceState given a '#route' write the path instead;
 *   • SouliaRoute.hash / hashOf(url) read a path back as '#route' — use them, never location.hash;
 *   • an old /#after-sales link (the server never sees the part after #) becomes /after-sales on arrival,
 *     and so does a hash link clicked or typed while the app is open.
 * ⚠ A new page's slug must be added to SLUGS — test/unit/share-links.spec.ts checks it against NAV_ITEMS.
 * Anything else after '#' is left alone. Not http(s) (a file opened from disk) → hash addresses as before. */
(function () {
  'use strict';
  if (!/^https?:$/.test(location.protocol)) return;
  var SLUGS = new Set(['dashboard', 'transaction', 'new-transaction', 'shopify-orders', 'movements', 'transactions',
    'inventory', 'barcodes', 'warehouse-management', 'warehouse-layout', 'supplier-labels', 'products', 'product',
    'promotions', 'categories', 'category-profile', 'collection-profile', 'complaints', 'complaint-detail',
    'followups', 'follow-up-board', 'after-sales', 'csp', 'clients', 'pickup-orders', 'approvals', 'suppliers',
    'supplier-profile', 'expenses', 'reports', 'vault', 'users', 'roles', 'settings', 'userhub', 'invoice-view']);
  // The one screen that keeps its filters in the address ('#shopify-orders/deposits/log?period=all').
  var QUERY_PAGE = /^\/shopify-orders\/deposits\/log\/?$/;
  var QUERY_KEYS = ['period', 'from', 'to', 'method', 'min', 'max', 'sender', 'search', 'status', 'screenshotTime', 'page'];
  var nativePush = history.pushState, nativeReplace = history.replaceState;

  function isRoute(route) { return SLUGS.has(route.split(/[/?]/)[0]); }

  /** Any address → the same address with a '#route' turned into a path. Everything else comes back as given. */
  function clean(value) {
    if (value == null) return value;
    var url;
    try { url = new URL(value, location.href); } catch (_) { return value; }
    var route = url.hash.slice(1);
    if (url.origin !== location.origin || !isRoute(route)) return value;
    var cut = route.indexOf('?');
    if (QUERY_PAGE.test(url.pathname)) QUERY_KEYS.forEach(function (key) { url.searchParams.delete(key); });
    url.hash = '';
    url.pathname = '/' + (cut < 0 ? route : route.slice(0, cut)).replace(/\/+$/, '');
    if (cut >= 0) new URLSearchParams(route.slice(cut + 1)).forEach(function (v, key) { url.searchParams.set(key, v); });
    return url.href;
  }

  /** The route an address names, in the app's '#route' notation ('' = none). */
  function hashOf(value) {
    var url = new URL(value == null ? location.href : value, location.href);
    if (isRoute(url.hash.slice(1))) return url.hash;
    var path = url.pathname.slice(1).replace(/\/+$/, '');
    if (!isRoute(path)) return url.hash;
    if (QUERY_PAGE.test(url.pathname)) {
      var query = new URLSearchParams();
      QUERY_KEYS.forEach(function (key) { if (url.searchParams.has(key)) query.set(key, url.searchParams.get(key)); });
      if (query.toString()) path += '?' + query;
    }
    return '#' + path;
  }

  /** '#route' → '/route', for an <a href> or a copied link. */
  function href(route) { return '/' + String(route).replace(/^#?\/?/, ''); }

  history.pushState = function (state, title, url) { return nativePush.call(history, state, title, clean(url)); };
  history.replaceState = function (state, title, url) { return nativeReplace.call(history, state, title, clean(url)); };

  function adopt() {
    if (!isRoute(location.hash.slice(1))) return false;
    nativeReplace.call(history, history.state, '', clean(location.href));
    return true;
  }
  adopt();
  // Registered before the app's own listeners, so they only ever see the path. The browser announces a hash
  // link twice (popstate, then hashchange): the second announcement of one already adopted stops here.
  var adopted = '';
  window.addEventListener('popstate', function () { var from = location.href; if (adopt()) adopted = from; });
  window.addEventListener('hashchange', function (event) {
    if (adopted && adopted === event.newURL) { adopted = ''; event.stopImmediatePropagation(); return; }
    adopt();
  });
  // A plain link to a page (<a href="/clients">) that no handler took: open it inside the app, not by a reload.
  // Going through location.hash keeps the app's own checks (unsaved work, permissions) on the way.
  window.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var link = event.target && event.target.closest && event.target.closest('a[href^="/"]');
    if (!link || link.target && link.target !== '_self' || link.hasAttribute('download')) return;
    var url = new URL(link.href);
    if (url.origin !== location.origin || !isRoute(url.pathname.slice(1))) return;
    event.preventDefault();
    if (hashOf(url) !== hashOf()) location.hash = hashOf(url);
  });

  window.SouliaRoute = { get hash() { return hashOf(); }, hashOf: hashOf, clean: clean, href: href };
})();
