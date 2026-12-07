import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useToast } from '../context/AppProviders';

/**
 * Listas de apoio dos formulários. Ficam em cache longo porque contas,
 * categorias e cartões mudam com muito menos frequência que lançamentos.
 */
const LOOKUP_OPTIONS = { staleTime: 5 * 60 * 1000 };

export const useAccounts = (params) =>
  useQuery({
    queryKey: ['accounts', params],
    queryFn: () => api.get('/accounts', params),
    ...LOOKUP_OPTIONS,
  });

export const useCategories = (kind) =>
  useQuery({
    queryKey: ['categories', kind],
    queryFn: () => api.get('/categories', { kind, flat: true }),
    ...LOOKUP_OPTIONS,
  });

export const useCategoryTree = (kind) =>
  useQuery({
    queryKey: ['categories-tree', kind],
    queryFn: () => api.get('/categories', { kind }),
    ...LOOKUP_OPTIONS,
  });

export const useCards = () =>
  useQuery({
    queryKey: ['cards'],
    queryFn: () => api.get('/cards'),
    ...LOOKUP_OPTIONS,
  });

/**
 * Mapa de dependências entre telas — a origem do bug 1.
 *
 * Cada chave de domínio expande para TODAS as consultas que derivam dela.
 * Antes, cada página declarava à mão as chaves que achava que dependiam da
 * sua mutação — e várias ficavam de fora (ex.: mutações declaravam
 * `['reports']`, mas as consultas de relatório usam `report-summary`,
 * `report-indicators`, `report-category`...; `statement`, `invoice-tx` e
 * `calendar-day` nunca eram invalidadas por ninguém). O TanStack Query só
 * invalida por prefixo de chave, não por "parecido", então esses dados
 * ficavam velhos até o F5.
 *
 * Regra: a página declara só o domínio que mudou (`['transactions']`,
 * `['accounts']`...); a expansão para as consultas derivadas acontece aqui,
 * num lugar só — não dá mais para esquecer uma chave numa página.
 */
const INVALIDATION_MAP = {
  transactions: [
    'transactions', 'accounts', 'cards', 'budgets', 'dashboard', 'calendar',
    'calendar-day', 'statement', 'history', 'reports', 'report-summary',
    'report-indicators', 'report-category', 'report-account', 'report-card',
    'report-method', 'report-comparison',
  ],
  accounts: [
    'accounts', 'dashboard', 'statement', 'history', 'reports',
    'report-summary', 'report-indicators', 'report-account', 'networth',
  ],
  transfers: [
    'transfers', 'transactions', 'accounts', 'dashboard', 'calendar',
    'calendar-day', 'statement', 'history', 'reports', 'report-summary',
    'report-indicators', 'report-account', 'networth',
  ],
  cards: [
    'cards', 'invoices', 'invoice-tx', 'dashboard', 'reports',
    'report-summary', 'report-indicators', 'report-card', 'history',
  ],
  invoices: [
    'invoices', 'invoice-tx', 'cards', 'accounts', 'transactions',
    'dashboard', 'calendar', 'calendar-day', 'reports', 'report-summary',
    'report-indicators', 'report-card', 'history',
  ],
  investments: [
    'investments', 'investment', 'allocation', 'evolution', 'dashboard',
    'networth', 'reports', 'report-summary', 'report-indicators', 'history',
  ],
  goals: ['goals', 'goal', 'dashboard', 'networth', 'history'],
  budgets: ['budgets', 'history'],
  categories: [
    'categories', 'categories-tree', 'category-usage', 'transactions',
    'reports', 'report-category', 'history',
  ],
  networth: ['networth', 'dashboard', 'history'],
  reports: [
    'reports', 'report-summary', 'report-indicators', 'report-category',
    'report-account', 'report-card', 'report-method', 'report-comparison',
  ],
  calendar: ['calendar', 'calendar-day'],
  dashboard: ['dashboard'],
  user: ['user'],
  trash: ['trash', 'history'],
  // Restaurar/excluir da lixeira pode trazer de volta qualquer entidade, então
  // invalida tudo o que depende de dados do usuário.
  history: [
    'history', 'trash', 'transactions', 'accounts', 'transfers', 'cards',
    'invoices', 'invoice-tx', 'investments', 'investment', 'allocation',
    'evolution', 'goals', 'goal', 'budgets', 'categories', 'categories-tree',
    'category-usage', 'networth', 'dashboard', 'calendar', 'calendar-day',
    'statement', 'reports', 'report-summary', 'report-indicators',
    'report-category', 'report-account', 'report-card', 'report-method',
    'report-comparison',
  ],
};

/** Expande as chaves de domínio declaradas numa mutação para as consultas reais. */
export function expandInvalidations(keys) {
  const out = [];
  for (const key of keys ?? []) {
    const expanded = INVALIDATION_MAP[key] ?? [key];
    for (const k of expanded) if (!out.includes(k)) out.push(k);
  }
  return out;
}

/**
 * Mutação com invalidação e aviso padronizados.
 * `invalidate` recebe as chaves de domínio que ficaram obsoletas.
 */
export function useApiMutation({ mutationFn, invalidate = [], successMessage, onSuccess }) {
  const queryClient = useQueryClient();
  const toast = useToast();

  return useMutation({
    mutationFn,
    onSuccess: async (data, variables) => {
      // A invalidação é aguardada: quando o modal fecha e o toast aparece, a
      // lista já foi recarregada — a tela não mostra dado velho nem por um
      // instante. Sem o await, o refetch corria em paralelo e, com a API
      // fria/lenta, o usuário via a lista antiga até ele terminar.
      await Promise.all(
        expandInvalidations(invalidate).map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
      // Saldos e patrimônio dependem de quase tudo: revalidam sempre.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['networth'] }),
      ]);

      const message = typeof successMessage === 'function' ? successMessage(data) : successMessage;
      if (message) toast.success(message);
      onSuccess?.(data, variables);
    },
    onError: (err) => toast.error(err.message),
  });
}

/** Opções de <Select> para contas. */
export function accountOptions(data) {
  return (data?.data ?? []).map((a) => ({ value: a.id, label: a.name }));
}

/** Opções de categoria com subcategorias indentadas. */
export function categoryOptions(data) {
  const list = data?.data ?? [];
  const parents = list.filter((c) => !c.parent_id);
  const options = [];
  for (const parent of parents) {
    options.push({ value: parent.id, label: parent.name });
    for (const child of list.filter((c) => c.parent_id === parent.id)) {
      options.push({ value: child.id, label: `   ${child.name}` });
    }
  }
  return options;
}
