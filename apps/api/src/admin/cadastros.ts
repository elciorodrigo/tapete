import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { pool } from "../db.js";
import { normalizarTelefone } from "../whatsapp/cliente.js";
import { encerrarSessoes, exigirSessao } from "./auth.js";
import { gerarHash, gerarSenhaAleatoria } from "./senha.js";

type Papel = "admin" | "atendente" | "operador";

function soAdmin(req: FastifyRequest, reply: FastifyReply): boolean {
  if (req.usuario!.role === "admin") return true;
  reply.code(403).send({ erro: "Só administradores alteram usuários." });
  return false;
}

function nomeUsuario(valor: unknown): string {
  const nome = typeof valor === "string" ? valor.trim() : "";
  if (nome.length < 2) throw new Error("Informe o nome.");
  if (nome.length > 120) throw new Error("O nome passou de 120 caracteres.");
  return nome;
}

function emailUsuario(valor: unknown): string {
  const email = typeof valor === "string" ? valor.trim().toLowerCase() : "";
  if (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Informe um e-mail válido.");
  return email;
}

function papelUsuario(valor: unknown): Papel {
  if (valor === "admin" || valor === "atendente" || valor === "operador") return valor;
  throw new Error("Escolha administrador, atendente ou operador.");
}

function senhaInformada(valor: unknown): string | null {
  if (typeof valor !== "string" || valor.trim() === "") return null;
  const senha = valor.normalize("NFKC");
  if (senha.length < 8) throw new Error("A senha precisa ter pelo menos 8 caracteres.");
  if (senha.length > 200) throw new Error("A senha passou de 200 caracteres.");
  return senha;
}

function rotuloPapel(papel: string): string {
  if (papel === "admin") return "Administrador";
  if (papel === "operador") return "Operador";
  return "Atendente";
}

function telefoneOuNulo(valor: unknown): string | null {
  if (typeof valor !== "string" || !valor.trim()) return null;
  const telefone = normalizarTelefone(valor);
  if (!telefone) throw new Error("WhatsApp inválido. Use o DDD e o número.");
  return telefone;
}

function nomeDe(valor: unknown): string {
  const nome = typeof valor === "string" ? valor.trim() : "";
  if (nome.length < 2) throw new Error("Informe o nome do cliente.");
  if (nome.length > 120) throw new Error("O nome passou de 120 caracteres.");
  return nome;
}

export async function rotasCadastros(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", exigirSessao);

  app.get<{ Querystring: { q?: string } }>("/admin/api/clientes", async (req) => {
    const q = req.query.q?.trim() ?? "";
    const { rows } = await pool.query<{
      id: string;
      nome: string | null;
      wa_id: string | null;
      created_at: Date;
      pedidos: number;
      ultimo_pedido: Date | null;
    }>(
      `select c.id, c.nome, c.wa_id, c.created_at,
              count(q.id)::int as pedidos,
              max(q.created_at) as ultimo_pedido
         from clientes c
         left join quotes q on q.cliente_id = c.id
        where $1 = ''
           or c.nome ilike '%' || $1 || '%'
           or coalesce(c.wa_id, '') like '%' || $1 || '%'
        group by c.id
        order by coalesce(max(q.created_at), c.created_at) desc
        limit 200`,
      [q.replace(/\D/g, "").length >= 8 ? q.replace(/\D/g, "") : q],
    );
    return {
      clientes: rows.map((r) => ({
        id: Number(r.id),
        nome: r.nome || "Cliente",
        telefone: r.wa_id,
        pedidos: r.pedidos,
        ultimo_pedido: r.ultimo_pedido?.toISOString() ?? null,
        criado_em: r.created_at.toISOString(),
      })),
    };
  });

  app.get<{ Params: { id: string } }>("/admin/api/clientes/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ erro: "Cliente inválido" });
    const cliente = await pool.query<{ id: string; nome: string | null; wa_id: string | null; created_at: Date }>(
      "select id, nome, wa_id, created_at from clientes where id = $1",
      [id],
    );
    const row = cliente.rows[0];
    if (!row) return reply.code(404).send({ erro: "Cliente não encontrado" });
    const pedidos = await pool.query<{
      id: string;
      number: string;
      status: string;
      etapa: string | null;
      total_cents: number;
      modality: string;
      created_at: Date;
    }>(
      `select q.id, q.number, q.status, e.nome as etapa, q.total_cents, q.modality, q.created_at
         from quotes q
         left join etapas e on e.id = q.etapa_id
        where q.cliente_id = $1
        order by q.id desc`,
      [id],
    );
    return {
      id: Number(row.id),
      nome: row.nome || "Cliente",
      telefone: row.wa_id,
      criado_em: row.created_at.toISOString(),
      pedidos: pedidos.rows.map((p) => ({
        id: Number(p.id),
        numero: p.number,
        etapa: p.status === "CANCELADO" ? "Cancelado" : p.etapa || "Novo",
        total_cents: p.total_cents,
        modalidade: p.modality,
        criado_em: p.created_at.toISOString(),
      })),
    };
  });

  app.post<{ Body: { nome?: unknown; telefone?: unknown } }>("/admin/api/clientes", async (req, reply) => {
    try {
      const nome = nomeDe(req.body?.nome);
      const telefone = telefoneOuNulo(req.body?.telefone);
      const { rows } = await pool.query<{ id: string }>(
        "insert into clientes (nome, wa_id) values ($1, $2) returning id",
        [nome, telefone],
      );
      return reply.code(201).send({ id: Number(rows[0]!.id) });
    } catch (err) {
      const codigo = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (codigo === "23505") return reply.code(409).send({ erro: "Já existe um cliente com esse WhatsApp." });
      return reply.code(400).send({ erro: err instanceof Error ? err.message : "Não foi possível cadastrar." });
    }
  });

  app.patch<{ Params: { id: string }; Body: { nome?: unknown; telefone?: unknown } }>("/admin/api/clientes/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ erro: "Cliente inválido" });
    try {
      const nome = nomeDe(req.body?.nome);
      const telefone = telefoneOuNulo(req.body?.telefone);
      const { rowCount } = await pool.query("update clientes set nome = $2, wa_id = $3, updated_at = now() where id = $1", [
        id,
        nome,
        telefone,
      ]);
      if (rowCount !== 1) return reply.code(404).send({ erro: "Cliente não encontrado" });
      if (telefone) await pool.query("update quotes set wa_id = $2, updated_at = now() where cliente_id = $1", [id, telefone]);
      return { id, nome, telefone };
    } catch (err) {
      const codigo = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (codigo === "23505") return reply.code(409).send({ erro: "Já existe um cliente com esse WhatsApp." });
      return reply.code(400).send({ erro: err instanceof Error ? err.message : "Não foi possível salvar." });
    }
  });

  app.get("/admin/api/origens", async () => {
    const { rows } = await pool.query<{ id: string; nome: string; ativo: boolean }>(
      "select id, nome, ativo from origens order by nome",
    );
    return { origens: rows.map((r) => ({ id: Number(r.id), nome: r.nome, ativo: r.ativo })) };
  });

  app.post<{ Body: { nome?: unknown } }>("/admin/api/origens", async (req, reply) => {
    if (req.usuario!.role !== "admin") return reply.code(403).send({ erro: "só administradores alteram o cadastro" });
    const nome = typeof req.body?.nome === "string" ? req.body.nome.trim() : "";
    if (nome.length < 2) return reply.code(400).send({ erro: "Informe a origem." });
    try {
      const { rows } = await pool.query<{ id: string }>("insert into origens (nome) values ($1) returning id", [nome]);
      return reply.code(201).send({ id: Number(rows[0]!.id), nome, ativo: true });
    } catch {
      return reply.code(409).send({ erro: "Essa origem já existe." });
    }
  });

  app.patch<{ Params: { id: string }; Body: { ativo?: boolean } }>("/admin/api/origens/:id", async (req, reply) => {
    if (req.usuario!.role !== "admin") return reply.code(403).send({ erro: "só administradores alteram o cadastro" });
    const id = Number(req.params.id);
    const { rowCount } = await pool.query("update origens set ativo = $2 where id = $1", [id, req.body?.ativo === true]);
    if (rowCount !== 1) return reply.code(404).send({ erro: "Origem não encontrada" });
    return { id, ativo: req.body?.ativo === true };
  });

  app.get("/admin/api/usuarios", async () => {
    const { rows } = await pool.query<{ id: string; name: string; email: string; role: string; active: boolean; last_login_at: Date | null }>(
      "select id, name, email, role, active, last_login_at from admin_users order by name",
    );
    return {
      usuarios: rows.map((r) => ({
        id: Number(r.id),
        nome: r.name,
        email: r.email,
        perfil: r.role === "admin" || r.role === "operador" ? r.role : "atendente",
        papel: rotuloPapel(r.role),
        ativo: r.active,
        ultimo_acesso: r.last_login_at?.toISOString() ?? null,
      })),
    };
  });

  app.post<{ Body: { nome?: unknown; email?: unknown; perfil?: unknown; senha?: unknown } }>("/admin/api/usuarios", async (req, reply) => {
    if (!soAdmin(req, reply)) return;
    try {
      const nome = nomeUsuario(req.body?.nome);
      const email = emailUsuario(req.body?.email);
      const perfil = papelUsuario(req.body?.perfil);
      const gerada = senhaInformada(req.body?.senha) === null;
      const senha = senhaInformada(req.body?.senha) ?? gerarSenhaAleatoria();
      const { rows } = await pool.query<{ id: string }>(
        `insert into admin_users (name, email, password_hash, role)
         values ($1, $2, $3, $4)
         returning id`,
        [nome, email, await gerarHash(senha), perfil],
      );
      return reply.code(201).send({
        id: Number(rows[0]!.id),
        nome,
        email,
        perfil,
        papel: rotuloPapel(perfil),
        ativo: true,
        senha,
        gerada,
      });
    } catch (err) {
      const codigo = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (codigo === "23505") return reply.code(409).send({ erro: "Já existe um usuário com esse e-mail." });
      return reply.code(400).send({ erro: err instanceof Error ? err.message : "Não foi possível criar o usuário." });
    }
  });

  app.patch<{ Params: { id: string }; Body: { ativo?: unknown; perfil?: unknown; senha?: unknown; gerar_senha?: unknown } }>(
    "/admin/api/usuarios/:id",
    async (req, reply) => {
      if (!soAdmin(req, reply)) return;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1) return reply.code(400).send({ erro: "Usuário inválido." });
      const proprio = id === Number(req.usuario!.id);
      if (proprio && req.body?.ativo === false) return reply.code(400).send({ erro: "Você não pode desativar o próprio acesso." });

      let perfil: Papel;
      let ativo: boolean;
      let novaSenha: string | null;
      const client = await pool.connect();
      try {
        await client.query("begin");
        const atual = await client.query<{ role: Papel; active: boolean }>(
          "select role, active from admin_users where id = $1 for update",
          [id],
        );
        const row = atual.rows[0];
        if (!row) {
          await client.query("rollback");
          return reply.code(404).send({ erro: "Usuário não encontrado." });
        }

        perfil = req.body?.perfil === undefined ? row.role : papelUsuario(req.body.perfil);
        ativo = typeof req.body?.ativo === "boolean" ? req.body.ativo : row.active;
        novaSenha = req.body?.gerar_senha === true ? gerarSenhaAleatoria() : senhaInformada(req.body?.senha);
        const segueAdmin = perfil === "admin" && ativo;
        if (row.role === "admin" && row.active && !segueAdmin) {
          const outros = await client.query<{ n: number }>(
            "select count(*)::int as n from admin_users where role = 'admin' and active and id <> $1",
            [id],
          );
          if ((outros.rows[0]?.n ?? 0) === 0) {
            await client.query("rollback");
            return reply.code(400).send({ erro: "Precisa restar um administrador ativo." });
          }
        }

        await client.query(
          `update admin_users
              set role = $2,
                  active = $3,
                  password_hash = coalesce($4, password_hash),
                  failed_attempts = case when $4 is not null or $3 then 0 else failed_attempts end,
                  locked_until = case when $4 is not null or $3 then null else locked_until end
            where id = $1`,
          [id, perfil, ativo, novaSenha ? await gerarHash(novaSenha) : null],
        );
        await client.query("commit");
      } catch (err) {
        await client.query("rollback").catch(() => {});
        return reply.code(400).send({ erro: err instanceof Error ? err.message : "Não foi possível salvar." });
      } finally {
        client.release();
      }

      if (!ativo || novaSenha) await encerrarSessoes(id, proprio && ativo ? req.cookies.tapete_sessao : undefined);
      return { id, perfil, papel: rotuloPapel(perfil), ativo, senha: novaSenha };
    },
  );
}
