/**
 * Teste de interface (jsdom) das correções — contra o backend LOCAL.
 * Verifica o que só dá para ver na tela:
 *  bug 1: criar receita na UI e ver a lista atualizar SEM recarregar
 *  bug 2: perna de destino da transferência com "+" no Dashboard
 *  bug 6: menu "Ações" renderizado via portal (não cortado pela tabela)
 *  bug 11: eixo Y do gráfico sem "R$ 0,04" quando tudo é zero
 * Uso: node /tmp/cf-ui-test.mjs
 */
import { JSDOM } from 'jsdom';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const BASE = (process.argv[2] ?? 'http://localhost:4000').replace(/\/$/, '');
let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${label}`); }
  else { fail++; console.log(`  FAIL  ${label} ${extra}`); }
};

// ---------- DOM (mesma montagem do render-test.mjs) ----------
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `${BASE}/`, pretendToBeVisual: true });
const definir = (nome, valor) => {
  try { globalThis[nome] = valor; }
  catch { Object.defineProperty(globalThis, nome, { value: valor, configurable: true, writable: true }); }
};
for (const nome of ['window', 'document', 'navigator', 'location', 'HTMLElement', 'Element', 'Node', 'getComputedStyle', 'localStorage', 'SVGElement', 'Image', 'DOMParser']) {
  definir(nome, dom.window[nome]);
}
definir('requestAnimationFrame', (cb) => setTimeout(() => cb(Date.now()), 0));
definir('cancelAnimationFrame', clearTimeout);
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
definir('matchMedia', dom.window.matchMedia);
class ObservadorDeTamanho {
  constructor(cb) { this.cb = cb; }
  observe(alvo) { this.cb([{ target: alvo, contentRect: { width: 800, height: 400 } }], this); }
  unobserve() {}
  disconnect() {}
}
definir('ResizeObserver', ObservadorDeTamanho);
dom.window.ResizeObserver = ObservadorDeTamanho;
for (const prop of ['offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight']) {
  Object.defineProperty(dom.window.HTMLElement.prototype, prop, { configurable: true, get() { return prop.includes('Width') ? 800 : 400; } });
}
const fetchOriginal = globalThis.fetch;
definir('fetch', (input, init) => {
  const url = typeof input === 'string' ? input : (input?.url ?? input?.href ?? String(input));
  return fetchOriginal(url.startsWith('/') ? `${BASE}${url}` : url, init);
});

const api = async (token, method, path, body) => {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
};

const waitFor = async (label, fn, timeout = 25000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const out = fn();
    if (out) return out;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`tempo esgotado esperando: ${label}`);
};

// Preenche input controlado do React.
const setInput = (input, value) => {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
};
const clickByText = (scope, tag, text) => {
  const els = [...scope.querySelectorAll(tag)].filter((el) => el.textContent.trim() === text || el.textContent.trim().startsWith(text));
  if (!els.length) throw new Error(`botão "${text}" não encontrado`);
  els[0].click();
  return els[0];
};

// ---------- usuário e contas via API ----------
const reg = await api(null, 'POST', '/auth/register', { name: 'Teste UI', email: `ui${Date.now()}@teste.com`, password: 'Teste1234!' });
const T = reg.accessToken;
dom.window.localStorage.setItem('fin.accessToken', reg.accessToken);
dom.window.localStorage.setItem('fin.refreshToken', reg.refreshToken);
dom.window.localStorage.setItem('fin.user', JSON.stringify(reg.user));

const FRONTEND = path.dirname(fileURLToPath(import.meta.url));
const vite = await createServer({
  root: FRONTEND,
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  ssr: { external: ['react', 'react-dom', 'react-dom/client', 'react-router-dom', '@tanstack/react-query', 'recharts', 'lucide-react'] },
});
const React = (await import('react')).default;
const { createRoot } = await import('react-dom/client');
const { MemoryRouter } = await import('react-router-dom');
const { AppProviders } = await vite.ssrLoadModule('/src/context/AppProviders.jsx');

const mount = async (modPath, props = {}) => {
  const container = dom.window.document.createElement('div');
  dom.window.document.body.appendChild(container);
  const { default: Tela } = await vite.ssrLoadModule(modPath);
  const root = createRoot(container);
  root.render(React.createElement(MemoryRouter, null, React.createElement(AppProviders, null, React.createElement(Tela, props))));
  await waitFor('conteúdo da tela', () => (container.textContent ?? '').trim().length >= 10);
  return { container, root };
};
const unmount = ({ container, root }) => { root.unmount(); container.remove(); };

console.log('\n== bug 11: eixo Y com tudo zerado ==');
{
  // O Recharts não desenha ticks no jsdom; afirma-se o domínio usado pelo
  // eixo: com tudo em zero, o teto é R$ 1,00 (100 centavos) — nunca R$ 0,04.
  const charts = await vite.ssrLoadModule('/src/components/charts/index.jsx');
  const [minFn, maxFn] = charts.MONEY_DOMAIN;
  check('teto mínimo do eixo é 100 centavos (R$ 1,00)', maxFn(0) === 100 && maxFn(50) === 100, JSON.stringify(maxFn(0)));
  check('teto acompanha valores maiores', maxFn(5000) === 5000);
  check('piso é 0 quando não há negativos', minFn(0) === 0);
  check('piso mantém negativos reais', minFn(-500) === -500);
  const m = await mount('/src/pages/Reports.jsx');
  await waitFor('gráfico Receitas x Despesas', () => m.container.textContent.includes('Receitas x Despesas'));
  check('Relatórios renderiza com dados zerados', m.container.textContent.includes('Receitas x Despesas'));
  unmount(m);
}

console.log('\n== bug 1: criar receita na UI e ver a lista sem F5 ==');
const acc = await api(T, 'POST', '/accounts', { name: 'Conta UI', type: 'checking', initial_balance: 0, color: '#6366f1' });
{
  const m = await mount('/src/pages/Transactions.jsx', { kind: 'income' });
  await waitFor('estado vazio da lista', () => m.container.textContent.includes('Nenhuma receita encontrada'));
  check('lista começa vazia', m.container.textContent.includes('Nenhuma receita encontrada'));
  // Abrir o formulário
  clickByText(m.container, 'button', 'Nova receita');
  await waitFor('modal do formulário', () => dom.window.document.querySelector('input[placeholder="Ex.: Salário de março"]'));
  const descInput = dom.window.document.querySelector('input[placeholder="Ex.: Salário de março"]');
  const moneyInput = dom.window.document.querySelector('input[placeholder="0,00"]');
  setInput(descInput, 'Salário UI teste');
  setInput(moneyInput, '2000');
  // Enviar (o botão é submit do form)
  const form = dom.window.document.querySelector('#transaction-form');
  const submitBtn = [...dom.window.document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Criar lançamento');
  submitBtn.click();
  await new Promise((r) => setTimeout(r, 500));
  if (!m.container.textContent.includes('Salário UI teste')) {
    // fallback: dispara o submit direto no form
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  }
  // SEM recarregar a página: a lista deve mostrar o lançamento novo.
  await waitFor('lançamento aparecer na lista', () => m.container.textContent.includes('Salário UI teste'));
  check('lista atualizou sem F5 após criar', m.container.textContent.includes('Salário UI teste'));
  // O formato usa espaço inseparável (R$\u00A02.000,00): busca só o número.
  check('total da página atualizou (R$ 2.000,00)', m.container.textContent.includes('2.000,00'));
  unmount(m);
}

console.log('\n== bug 2: transferência com sinal certo no Dashboard ==');
{
  const acc2 = await api(T, 'POST', '/accounts', { name: 'Carteira UI', type: 'wallet', initial_balance: 500, color: '#f59e0b' });
  const tr = await api(T, 'POST', '/transfers', { from_account_id: acc.data.id, to_account_id: acc2.data.id, amount: 100, date: '2026-12-07', description: 'Transferência UI' });
  if (!tr.data?.id) throw new Error('falha ao criar transferência via API: ' + JSON.stringify(tr).slice(0, 200));
  const m = await mount('/src/pages/Dashboard.jsx');
  await waitFor('Últimas movimentações', () => m.container.textContent.includes('Últimas movimentações'));
  await waitFor('transferência na lista', () => m.container.textContent.includes('Transferência UI'));
  const html = m.container.textContent.replace(/\u00A0/g, ' ');
  check('perna de destino mostra +R$ 100,00', html.includes('+R$ 100,00'), html.slice(html.indexOf('Transferência UI'), html.indexOf('Transferência UI') + 120));
  check('perna de origem mostra −R$ 100,00', html.includes('−R$ 100,00'));
  unmount(m);
}

console.log('\n== bug 6: menu Ações abre via portal ==');
{
  const m = await mount('/src/pages/Transactions.jsx', { kind: 'income' });
  await waitFor('lançamento na lista', () => m.container.textContent.includes('Salário UI teste'));
  const actionsBtn = m.container.querySelector('button[aria-label="Ações"]');
  if (!actionsBtn) { check('botão Ações existe', false); }
  else {
    actionsBtn.click();
    await waitFor('menu aberto', () => dom.window.document.body.textContent.includes('Editar'));
    const menuInBody = [...dom.window.document.querySelectorAll('body > div')].some((d) => d.textContent.includes('Marcar como recebido'));
    check('menu renderizado no body (portal, fora da tabela)', menuInBody);
    check('menu tem as opções (Editar/Excluir)', dom.window.document.body.textContent.includes('Editar') && dom.window.document.body.textContent.includes('Excluir'));
  }
  unmount(m);
}

await vite.close();
console.log(`\n==== ${pass} PASS, ${fail} FAIL ====`);
process.exit(fail ? 1 : 0);
