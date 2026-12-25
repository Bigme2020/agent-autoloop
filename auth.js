// Session storage is scoped to this origin, including its port.
(() => {
  const originalFetch = window.fetch.bind(window);
  let token;
  try { token = sessionStorage.getItem('dashboard-session'); } catch { /* Storage can be disabled. */ }
  const ready = (async () => {
    if (token) {
      const status = await originalFetch('/api/session', { headers: { 'X-Dashboard-Session': token } });
      if (status.ok) return;
      token = undefined;
    }
    while (!token) {
      const secret = window.prompt('请输入启动终端中显示的一次性密钥：');
      if (secret === null) return;
      const response = await originalFetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ secret }) });
      if (response.ok) {
        token = (await response.json()).token;
        try { sessionStorage.setItem('dashboard-session', token); } catch { /* Keep this page authenticated. */ }
      } else window.alert('密钥不正确或已使用。请检查终端；必要时重启工作台。');
    }
  })();
  window.fetch = async (resource, options = {}) => {
    const url = new URL(typeof resource === 'string' ? resource : resource.url, location.href);
    if (url.origin !== location.origin || (options.method ?? 'GET').toUpperCase() !== 'POST') return originalFetch(resource, options);
    await ready;
    const headers = new Headers(options.headers);
    if (token) headers.set('X-Dashboard-Session', token);
    return originalFetch(resource, { ...options, headers });
  };
})();
