import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { pool } from "../db.js";
import { listarEtapas } from "../etapas.js";
import { avisarEtapa } from "../whatsapp/avisos.js";
import { whatsappDaApi } from "../whatsapp/registro.js";
import type { Papel } from "./auth.js";
import { exigirSessao } from "./auth.js";

export type Fase = "lavagem" | "secagem" | "relavagem" | "pronta" | "devolvida";

const FASES: Fase[] = ["lavagem", "secagem", "relavagem", "pronta", "devolvida"];

const PROXIMA: Record<Fase, Fase[]> = {
  lavagem: ["secagem", "relavagem"],
  secagem: ["pronta", "relavagem"],
  relavagem: ["lavagem"],
  pronta: ["devolvida"],
  devolvida: [],
};

export type Peca = {
  id: number;
  indice: number;
  etiqueta: string;
  nome: string;
  medidas: string;
  fase: Fase;
  problema: string;
  relavagens: number;
  fotos: number[];
};

const TELEFONE = "coalesce(nullif(q.wa_id, 'preview'), c.wa_id, q.wa_id)";

function papel(req: FastifyRequest): Papel {
  return req.usuario!.role;
}

function podeProduzir(req: FastifyRequest, reply: FastifyReply): boolean {
  if (papel(req) === "admin" || papel(req) === "atendente" || papel(req) === "operador") return true;
  reply.code(403).send({ erro: "Sem acesso à produção." });
  return false;
}

function podeEtiquetar(req: FastifyRequest, reply: FastifyReply): boolean {
  if (papel(req) === "admin" || papel(req) === "atendente") return true;
  reply.code(403).send({ erro: "Só o atendente gera etiqueta." });
  return false;
}

function medidaTexto(medidas: { formato?: string; largura?: number; comprimento?: number; diametro?: number } | undefined): string {
  const n = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
  if (medidas?.formato === "redondo" && typeof medidas.diametro === "number") return `Redondo, Ø ${n(medidas.diametro)} m`;
  if (typeof medidas?.largura === "number" && typeof medidas.comprimento === "number") {
    return `Retangular, ${n(medidas.largura)} × ${n(medidas.comprimento)} m`;
  }
  return "";
}

function itensDaCotacao(items: unknown): { nome: string; medidas: string }[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const i = item as { tipo_nome?: string; medidas?: { formato?: string; largura?: number; comprimento?: number; diametro?: number } };
    return [{ nome: i.tipo_nome || "Tapete", medidas: medidaTexto(i.medidas) }];
  });
}

function faseDe(valor: unknown): Fase | null {
  return typeof valor === "string" && (FASES as string[]).includes(valor) ? (valor as Fase) : null;
}

export function situacaoDe(contagem: {
  pecas: number;
  devolvidas: number;
  prontas: number;
  relavagens: number;
  secagens: number;
  cancelado: boolean;
}): string {
  if (contagem.cancelado) return "Cancelado";
  if (contagem.pecas === 0) return "Aguardando etiqueta";
  if (contagem.devolvidas === contagem.pecas) return "Devolvido";
  if (contagem.relavagens > 0) return "Relavagem";
  if (contagem.prontas + contagem.devolvidas === contagem.pecas) return "Pronto para devolver";
  if (contagem.secagens + contagem.prontas + contagem.devolvidas === contagem.pecas) return "Secagem";
  return "Lavagem";
}

export async function pecasDoPedido(quoteId: number): Promise<Peca[]> {
  const { rows } = await pool.query<{
    id: string;
    indice: number;
    etiqueta: string;
    nome: string;
    medidas: string;
    fase: Fase;
    problema: string;
    relavagens: number;
    fotos: number[] | null;
  }>(
    `select p.id, p.indice, p.etiqueta, p.nome, p.medidas, p.fase, p.problema, p.relavagens,
            coalesce((select json_agg(f.id order by f.id) from peca_fotos f where f.peca_id = p.id), '[]'::json) as fotos
       from pecas p
      where p.quote_id = $1
      order by p.indice`,
    [quoteId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    indice: r.indice,
    etiqueta: r.etiqueta,
    nome: r.nome,
    medidas: r.medidas,
    fase: r.fase,
    problema: r.problema,
    relavagens: r.relavagens,
    fotos: (Array.isArray(r.fotos) ? r.fotos : []).map(Number),
  }));
}

function lerImagem(valor: unknown): { mime: string; bytes: Buffer } | null {
  if (typeof valor !== "string" || valor.length < 32) return null;
  const data = valor.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/);
  const mime = data?.[1] ?? "image/jpeg";
  const cru = (data?.[2] ?? valor).replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(cru)) return null;
  const bytes = Buffer.from(cru, "base64");
  if (bytes.length < 32 || bytes.length > 1_200_000) return null;
  return { mime: data ? mime : "image/jpeg", bytes };
}

async function avisarProducao(
  whatsapp: ReturnType<typeof whatsappDaApi>,
  quoteId: number,
  chave: "lavagem" | "secagem" | "devolvido",
): Promise<string | null> {
  const ja = await pool.query("select 1 from order_events where quote_id = $1 and to_status = $2 limit 1", [quoteId, chave]);
  if ((ja.rowCount ?? 0) > 0) return null;

  const pedido = await pool.query<{ number: string; wa_id: string; modality: string; total_cents: number }>(
    `select q.number, ${TELEFONE} as wa_id, q.modality, q.total_cents
       from quotes q
       left join clientes c on c.id = q.cliente_id
      where q.id = $1`,
    [quoteId],
  );
  const row = pedido.rows[0];
  if (!row) return null;

  let mensagem = "";
  if (chave === "devolvido") {
    mensagem = "Pedido {numero} foi devolvido. Obrigado por confiar na Tapetê.";
  } else {
    const etapa = (await listarEtapas(pool)).find((e) => e.nome.toLowerCase().includes(chave));
    mensagem = etapa?.mensagem ?? "";
  }
  await pool.query(
    `insert into order_events (quote_id, to_status, user_id, notify, message) values ($1, $2, null, $3, $2)`,
    [quoteId, chave, Boolean(mensagem.trim())],
  );
  if (!mensagem.trim()) return null;
  return avisarEtapa(
    pool,
    whatsapp,
    { id: quoteId, number: row.number, waId: row.wa_id, modality: row.modality, totalCents: row.total_cents },
    mensagem,
  );
}

async function sincronizarPedido(whatsapp: ReturnType<typeof whatsappDaApi>, quoteId: number): Promise<string | null> {
  const { rows } = await pool.query<{ fase: Fase }>("select fase from pecas where quote_id = $1", [quoteId]);
  const fases = rows.map((r) => r.fase);
  if (fases.length === 0) return null;
  const todas = (lista: Fase[]) => fases.every((f) => lista.includes(f));
  let status = "EM_LAVAGEM";
  let chave: "lavagem" | "secagem" | "devolvido" | null = "lavagem";
  if (todas(["devolvida"])) {
    status = "ENTREGUE";
    chave = "devolvido";
  } else if (todas(["pronta", "devolvida"])) {
    status = "PRONTO";
    chave = null;
  } else if (todas(["secagem", "pronta", "devolvida"])) {
    status = "EM_SECAGEM";
    chave = "secagem";
  }
  await pool.query("update quotes set status = $2, updated_at = now() where id = $1", [quoteId, status]);
  return chave ? avisarProducao(whatsapp, quoteId, chave) : null;
}

export async function rotasOperacao(app: FastifyInstance): Promise<void> {
  const whatsapp = whatsappDaApi(app.log);
  app.addHook("onRequest", exigirSessao);

  app.post<{ Params: { id: string } }>("/admin/api/pedidos/:id/etiquetar", async (req, reply) => {
    if (!podeEtiquetar(req, reply)) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ erro: "Pedido inválido." });

    const atual = await pool.query<{ number: string; status: string; items: unknown; wa_id: string; modality: string; total_cents: number }>(
      `select q.number, q.status, q.items, ${TELEFONE} as wa_id, q.modality, q.total_cents
         from quotes q
         left join clientes c on c.id = q.cliente_id
        where q.id = $1`,
      [id],
    );
    const pedido = atual.rows[0];
    if (!pedido) return reply.code(404).send({ erro: "Orçamento não encontrado." });
    if (pedido.status === "CANCELADO") return reply.code(400).send({ erro: "Orçamento cancelado." });

    const existentes = await pecasDoPedido(id);
    if (existentes.length > 0) return { pecas: existentes, aviso: null };

    const itens = itensDaCotacao(pedido.items);
    if (itens.length === 0) return reply.code(400).send({ erro: "Esse orçamento não tem tapete." });

    const client = await pool.connect();
    try {
      await client.query("begin");
      for (const [indice, item] of itens.entries()) {
        await client.query(
          `insert into pecas (quote_id, indice, etiqueta, nome, medidas, fase)
           values ($1, $2, $3, $4, $5, 'lavagem')`,
          [id, indice, `${pedido.number}-${indice + 1}`, item.nome, item.medidas],
        );
      }
      const primeira = (await listarEtapas(client)).at(0);
      await client.query("update quotes set status = $2, etapa_id = $3, updated_at = now() where id = $1", [
        id,
        primeira?.nome ?? pedido.status,
        primeira?.id ?? null,
      ]);
      await client.query(
        `insert into order_events (quote_id, from_status, to_status, user_id, notify, message)
         values ($1, $2, 'etiquetado', $3, false, $4)`,
        [id, pedido.status, req.usuario!.id, `${itens.length} etiqueta(s) geradas`],
      );
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      const codigo = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (codigo === "23505") return { pecas: await pecasDoPedido(id), aviso: null };
      throw err;
    } finally {
      client.release();
    }

    const etapa = (await listarEtapas(pool)).at(0);
    const aviso = etapa
      ? await avisarEtapa(
          pool,
          whatsapp,
          { id, number: pedido.number, waId: pedido.wa_id, modality: pedido.modality, totalCents: pedido.total_cents },
          etapa.mensagem,
        )
      : null;
    return { pecas: await pecasDoPedido(id), aviso, etapa_id: etapa?.id ?? null, etapa: etapa?.nome ?? "Novo" };
  });

  app.get<{ Querystring: { fase?: string } }>("/admin/api/operacao", async (req, reply) => {
    if (!podeProduzir(req, reply)) return;
    const fase = faseDe(req.query.fase);
    if (!fase) return reply.code(400).send({ erro: "Fase inválida." });
    const { rows } = await pool.query<{
      id: string;
      etiqueta: string;
      nome: string;
      medidas: string;
      fase: Fase;
      problema: string;
      relavagens: number;
      quote_id: string;
      number: string;
      customer_name: string;
      contato: string | null;
      wa_id: string;
      fotos: string;
      updated_at: Date;
    }>(
      `select p.id, p.etiqueta, p.nome, p.medidas, p.fase, p.problema, p.relavagens, p.updated_at,
              q.id as quote_id, q.number, q.customer_name, c.nome as contato, ${TELEFONE} as wa_id,
              (select count(*) from peca_fotos f where f.peca_id = p.id)::int as fotos
         from pecas p
         join quotes q on q.id = p.quote_id
         left join clientes c on c.id = q.cliente_id
        where p.fase = $1 and q.status <> 'CANCELADO'
        order by p.updated_at, p.id`,
      [fase],
    );
    return {
      pecas: rows.map((r) => ({
        id: Number(r.id),
        pedido_id: Number(r.quote_id),
        numero: r.number,
        etiqueta: r.etiqueta,
        nome: r.nome,
        medidas: r.medidas,
        fase: r.fase,
        problema: r.problema,
        relavagens: r.relavagens,
        cliente: r.contato || r.customer_name,
        telefone: r.wa_id === "preview" ? "" : r.wa_id,
        fotos: Number(r.fotos),
        atualizado_em: r.updated_at.toISOString(),
      })),
    };
  });

  app.post<{ Params: { id: string }; Body: { fase?: unknown; problema?: unknown } }>("/admin/api/pecas/:id/fase", async (req, reply) => {
    if (!podeProduzir(req, reply)) return;
    const id = Number(req.params.id);
    const destino = faseDe(req.body?.fase);
    if (!Number.isInteger(id) || !destino) return reply.code(400).send({ erro: "Informe a próxima fase." });
    if (destino === "devolvida" && papel(req) === "operador") {
      return reply.code(403).send({ erro: "A devolução fica com o atendente." });
    }

    const atual = await pool.query<{ fase: Fase; quote_id: string }>("select fase, quote_id from pecas where id = $1", [id]);
    const peca = atual.rows[0];
    if (!peca) return reply.code(404).send({ erro: "Peça não encontrada." });
    if (!PROXIMA[peca.fase].includes(destino)) return reply.code(400).send({ erro: "Essa passagem não existe." });

    const problema = typeof req.body?.problema === "string" ? req.body.problema.trim() : "";
    if (destino === "relavagem" && problema.length < 3) {
      return reply.code(400).send({ erro: "Diga qual é o problema da relavagem." });
    }

    await pool.query(
      `update pecas
          set fase = $2,
              problema = case when $2 = 'relavagem' then $3 else problema end,
              relavagens = relavagens + case when fase = 'relavagem' and $2 = 'lavagem' then 1 else 0 end,
              updated_at = now()
        where id = $1`,
      [id, destino, problema],
    );
    const aviso = await sincronizarPedido(whatsapp, Number(peca.quote_id));
    return { id, fase: destino, aviso };
  });

  app.post<{ Params: { id: string }; Body: { imagem?: unknown } }>("/admin/api/pecas/:id/fotos", async (req, reply) => {
    if (!podeProduzir(req, reply)) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ erro: "Peça inválida." });
    const imagem = lerImagem(req.body?.imagem);
    if (!imagem) return reply.code(400).send({ erro: "Envie uma foto JPG de até 1 MB." });
    const peca = await pool.query<{ fase: Fase }>("select fase from pecas where id = $1", [id]);
    if (!peca.rows[0]) return reply.code(404).send({ erro: "Peça não encontrada." });
    const { rows } = await pool.query<{ id: string }>(
      `insert into peca_fotos (peca_id, fase, mime, bytes, user_id) values ($1, $2, $3, $4, $5) returning id`,
      [id, peca.rows[0].fase, imagem.mime, imagem.bytes, req.usuario!.id],
    );
    return reply.code(201).send({ id: Number(rows[0]!.id) });
  });

  app.get<{ Params: { id: string; fotoId: string } }>("/admin/api/pecas/:id/fotos/:fotoId", async (req, reply) => {
    if (!podeProduzir(req, reply)) return;
    const pecaId = Number(req.params.id);
    const fotoId = Number(req.params.fotoId);
    const { rows } = await pool.query<{ mime: string; bytes: Buffer }>(
      "select mime, bytes from peca_fotos where id = $1 and peca_id = $2",
      [fotoId, pecaId],
    );
    const foto = rows[0];
    if (!foto) return reply.code(404).send({ erro: "Foto não encontrada." });
    return reply.type(foto.mime).send(foto.bytes);
  });
}
