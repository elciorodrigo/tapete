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
     on conflict (flow_token) do nothing`,
    [flowToken, waId],
  );
  if (waId !== "preview") {
    await pool.query(
      `update flow_sessions set wa_id = $2, updated_at = now()
        where flow_token = $1 and wa_id = 'preview'`,
      [flowToken, waId],
    );
  }
  const { rows } = await pool.query<{ wa_id: string; state: unknown; quote_id: string | null; closed_at: Date | null; valida: boolean }>(
    `select wa_id, state, quote_id, closed_at, expires_at > now() as valida
       from flow_sessions where flow_token = $1`,
    [flowToken],
  );
  const row = rows[0];
  if (!row || !row.valida) throw new SessaoInvalida();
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
        set state = '{"itens":[]}'::jsonb, quote_id = null, closed_at = null, updated_at = now()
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
