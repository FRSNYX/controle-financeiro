-- Correções da auditoria de 2026-12-07 (bugs 5 e 10).
--
-- Bug 10 — `projection_rate` era REAL (float de 32 bits): 0,008 virava
-- 0,00800000011920929 e o valor bruto vazava na tela. DOUBLE PRECISION
-- guarda o valor com precisão suficiente para a exibição com 2 casas.
-- Os valores já gravados são arredondados para 4 casas decimais (0,01%
-- de granularidade, igual à precisão do campo na tela de Preferências).
ALTER TABLE users ALTER COLUMN projection_rate TYPE DOUBLE PRECISION;
UPDATE users SET projection_rate = ROUND(projection_rate::numeric, 4)::double precision;

-- Bug 5 — o aporte que debita a conta gera uma transação de despesa; sem
-- guardar o vínculo, excluir o aporte deixava a despesa órfã (o dinheiro
-- continuava debitado sem o aporte correspondente). A coluna liga os dois.
ALTER TABLE goal_contributions
  ADD COLUMN IF NOT EXISTS transaction_id BIGINT REFERENCES transactions(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_goalcontrib_tx ON goal_contributions(transaction_id);
