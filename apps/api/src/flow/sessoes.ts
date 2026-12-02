import type { Pool } from "pg";
import { estadoInicial, type EstadoFluxo } from "./telas.js";

export class SessaoInvalida extends Error {}

export type Sessao = {
  waId: string;
  estado: EstadoFluxo;
  quoteId: number | null;
  fechadaEm: Date | null;
};

function estadoDe(valor: unknown): EstadoFluxo {
  let atual = valor;
  for (let i = 0; i < 2 && typeof atual === "string"; i++) {
    try {
      atual = JSON.parse(atual) as unknown;
    } catch {
      return estadoInicial();
    }
  }
  if (!atual || typeof atual !== "object" || !Array.isArray((atual as EstadoFluxo).itens)) return estadoInicial();
  return atual as EstadoFluxo;
}

export async function obterOuCriarSessao(pool: Pool, flowToken: string, waId = "preview"): Promise<Sessao> {
  await pool.query(
    `insert into flow_sessions (flow_token, wa_id, state, expires_at)
     values ($1, $2, '{"itens":[]}'::jsonb, now() + interval '7 days')
     on conflict (flow_token) do update
       set expires_at = now() + interval '7 days',
           state = case when flow_sessions.expires_at > now() then flow_sessions.state else '{"itens":[]}'::jsonb end,
           quote_id = case when flow_sessions.expires_at > now() then flow_sessions.quote_id else null end,
           closed_at = case when flow_sessions.expires_at > now() then flow_sessions.closed_at else null end,
           wa_id = case
             when flow_sessions.wa_id = 'preview' and excluded.wa_id <> 'preview' then excluded.wa_id
             else flow_sessions.wa_id
           end,
           updated_at = now()`,
    [flowToken, waId],
  );
  const { rows } = await pool.query<{ wa_id: string; state: unknown; quote_id: string | null; closed_at: Date | null }>(
    `select wa_id, state, quote_id, closed_at
       from flow_sessions where flow_token = $1`,
    [flowToken],
  );
  const row = rows[0];
  if (!row) throw new SessaoInvalida();
  return {
    waId: row.wa_id,
    estado: estadoDe(row.state),
    quoteId: row.quote_id == null ? null : Number(row.quote_id),
    fechadaEm: row.closed_at,
  };
}

/** O mesmo flow_token volta quando a pessoa abre outro orçamento. A sessão antiga não pode seguir valendo. */
export async function reabrirSessao(pool: Pool, flowToken: string): Promise<void> {
  await pool.query(
    `update flow_sessions
        set state = '{"itens":[]}'::jsonb, quote_id = null, closed_at = null,
            expires_at = now() + interval '7 days', updated_at = now()
      where flow_token = $1`,
    [flowToken],
  );
}

export async function salvarEstado(pool: Pool, flowToken: string, estado: EstadoFluxo): Promise<void> {
  await pool.query("update flow_sessions set state = $2::jsonb, updated_at = now() where flow_token = $1", [
    flowToken,
    JSON.stringify(estado),
  ]);
}

export async function fecharSessao(pool: Pool, flowToken: string, quoteId: number, estado: EstadoFluxo): Promise<void> {
  await pool.query(
    `update flow_sessions
        set state = $3::jsonb, quote_id = $2, closed_at = now(), updated_at = now()
      where flow_token = $1`,
    [flowToken, quoteId, JSON.stringify(estado)],
  );
}
