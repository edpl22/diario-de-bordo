// Cliente da API. Fala com o servidor Rust ou, sem servidor configurado,
// com a implementação local (localStorage) que segue as mesmas regras.
import { LocalServer } from './local.js';

const SETTINGS_KEY = 'diario.settings';

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `Erro ${status}`);
    this.status = status;
    this.conflict = body?.conflict || null;
  }
}

export function loadSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; }
}

export function saveSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

function configuredUrl() {
  const s = loadSettings();
  if (s.apiUrl !== undefined && s.apiUrl !== null) return s.apiUrl.trim();
  return (window.DIARIO_CONFIG?.apiUrl || '').trim();
}

export const api = {
  mode: 'local',          // 'remote' | 'local' | 'offline'
  base: '',
  key: '',
  local: null,
  authRequired: false,

  async connect() {
    const settings = loadSettings();
    this.key = settings.accessKey || '';
    let url = configuredUrl().replace(/\/+$/, '');

    // servido pelo próprio backend (cargo run): usa a mesma origem
    const sameOrigin = !url && location.protocol.startsWith('http') && !location.hostname.endsWith('github.io');
    if (sameOrigin) url = location.origin;

    if (url) {
      try {
        const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(6000) });
        const body = await res.json();
        if (!body?.ok) throw new Error('resposta inesperada');
        this.mode = 'remote';
        this.base = url;
        this.authRequired = !!body.auth_required;
        return this.mode;
      } catch (e) {
        if (!sameOrigin) {
          this.mode = 'offline';
          this.base = url;
          return this.mode;
        }
      }
    }
    this.mode = 'local';
    this.local = new LocalServer();
    return this.mode;
  },

  async request(method, path, body) {
    if (this.mode === 'local') return this.local.handle(method, path, body);
    if (this.mode === 'offline') throw new ApiError(0, { error: 'Sem conexão com o servidor.' });
    const headers = { 'Content-Type': 'application/json' };
    if (this.key) headers['X-Access-Key'] = this.key;
    let res;
    try {
      res = await fetch(`${this.base}/api${path}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, { error: 'Não foi possível falar com o servidor. Verifique a conexão.' });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  },

  get(path) { return this.request('GET', path); },
  post(path, body) { return this.request('POST', path, body ?? {}); },
  put(path, body) { return this.request('PUT', path, body); },
  del(path) { return this.request('DELETE', path); },
};

export function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== '' && v != null) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}
