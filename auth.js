// Session storage is scoped to this origin, including its port.
(() => {
  const originalFetch = window.fetch.bind(window);
  let token;
  try { token = sessionStorage.getItem('dashboard-session'); } catch { /* Storage can be disabled. */ }
  const ticket = /^#desktop-login=([a-f0-9]{64})$/.exec(location.hash)?.[1];
  if (ticket) history.replaceState(null, '', location.pathname + location.search);
  const login = async credentials => {
    const response = await originalFetch('/api/session', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(credentials),
    });
    if (!response.ok) return false;
    token = (await response.json()).token;
    try { sessionStorage.setItem('dashboard-session', token); } catch { /* Keep this page authenticated. */ }
    return true;
  };
  const ready = (async () => {
    if (ticket && await login({ ticket })) return;
    if (token) {
      const status = await originalFetch('/api/session', { headers: { 'X-Dashboard-Session': token } });
      if (status.ok) return;
      token = undefined;
    }
    while (!token) {
      const secret = window.prompt('请输入工作台启动日志里的一次性密钥：');
      if (secret === null || await login({ secret })) return;
      window.alert('密钥不正确或已使用。请打开桌面上的「事项工作台」重新登录。');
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
