// Supabase project settings (Project Settings -> API Keys -> Legacy -> anon public).
// The "anon public" key is designed to be public; your data is protected by the
// row-level-security rules in supabase/setup.sql (each user can only reach their own rows).
// Leave a project's values empty to run that environment in DEMO MODE (accounts stored only in this browser).
//
// Two environments, picked by the address the app is opened from:
//   live     https://lynnelkhoury-lb.github.io/liftlog/          (branch main)
//   staging  https://lynnelkhoury-lb.github.io/liftlog/staging/  (branch dev) and localhost
// Staging uses its own test database and its own browser storage, so testing never touches live data.
(() => {
  const PROJECTS = {
    live: {
      supabaseUrl: 'https://gpxwtlzgnszdpeprkmqc.supabase.co',
      supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdweHd0bHpnbnN6ZHBlcHJrbXFjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY1NTYxMTQsImV4cCI6MjExMjEzMjExNH0.OvW_buxybSy0IaSBptBB4yNX54urc6lpCcZ6foQd-E4',
    },
    staging: {
      supabaseUrl: 'https://smyltpzieulnyjemywjy.supabase.co',
      supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNteWx0cHppZXVsbnlqZW15d2p5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcyNDgwNzksImV4cCI6MjExMjgyNDA3OX0.wccpol5wpotnfDZbHzwsIWd_oW-m9W7_-eXyEN5rMjw',
    },
  };
  const staging = /\/staging(\/|$)/.test(location.pathname) || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  window.LIFTLOG_ENV = staging ? 'staging' : 'live';
  window.LIFTLOG_CONFIG = PROJECTS[window.LIFTLOG_ENV];
  if (!staging) return;
  // live and staging share one website origin, so keep staging's saved data under its own keys
  const P = 'liftlog:', SP = 'liftlog-staging:', ren = k => typeof k === 'string' && k.startsWith(P) ? SP + k.slice(P.length) : k;
  const { getItem, setItem, removeItem } = Storage.prototype;
  Storage.prototype.getItem = function (k) { return getItem.call(this, ren(k)); };
  Storage.prototype.setItem = function (k, v) { return setItem.call(this, ren(k), v); };
  Storage.prototype.removeItem = function (k) { return removeItem.call(this, ren(k)); };
  document.title = 'Lift Log · STAGING';
  const t = document.querySelector('meta[name="apple-mobile-web-app-title"]'); if (t) t.content = 'LL Staging';
  document.addEventListener('DOMContentLoaded', () => {
    const b = document.createElement('div'); b.className = 'env-ribbon'; b.textContent = 'STAGING';
    b.title = 'Test copy with its own test database'; document.body.appendChild(b);
  });
})();
