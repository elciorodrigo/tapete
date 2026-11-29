import { createHmac, timingSafeEqual, type KeyObject } from "node:crypto";
import { existsSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { ErroOrcamento } from "@tapete/core";
import { catalogo, catalogoComVersao } from "../catalogo.js";
import { vincularPedido } from "../clientes.js";
import { config } from "../config.js";
import { pool } from "../db.js";
import { confirmarPedido } from "../whatsapp/avisos.js";
import { normalizarTelefone } from "../whatsapp/cliente.js";
import { whatsappDaApi } from "../whatsapp/registro.js";
import { carregarChavePrivada, chaveDePem, cifrarResposta, decifrarPedido } from "./cripto.js";
import { gravarPedido } from "./pedidos.js";
import { SessaoInvalida, obterOuCriarSessao, reabrirSessao, salvarEstado } from "./sessoes.js";
import { consultarViaCep, estadoInicial, tratarFluxo } from "./telas.js";

let chaveCache: KeyObject | null = null;

function chavePrivada(): KeyObject {
  if (chaveCache) return chaveCache;
  chaveCache = config.flowPrivateKeyPem
    ? chaveDePem(config.flowPrivateKeyPem, config.flowPrivateKeyPassphrase)
    : carregarChavePrivada(config.flowPrivateKeyPath, config.flowPrivateKeyPassphrase);
  return chaveCache;
}

function assinaturaOk(raw: Buffer, header: string | undefined): boolean {
  const secret = config.meta.appSecret;
  if (!secret || !header) return true;
  const esperado = Buffer.from(`sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`);
  const recebido = Buffer.from(header);
  return recebido.length === esperado.length && timingSafeEqual(recebido, esperado);
}

function telefoneNoPedido(body: Record<string, unknown>, flowToken: string): string | null {
  const candidatos: unknown[] = [flowToken, body.from, body.wa_id];
  const data = body.data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const campos = data as Record<string, unknown>;
    candidatos.push(campos.wa_id, campos.phone, campos.from);
  }
  for (const candidato of candidatos) {
    if (typeof candidato !== "string") continue;
    const telefone = normalizarTelefone(candidato);
    if (telefone) return telefone;
  }
  return null;
}

export async function rotasFlow(app: FastifyInstance): Promise<void> {
  const chavePresente = Boolean(config.flowPrivateKeyPem) || existsSync(config.flowPrivateKeyPath);
  app.log.info({ origem: config.flowPrivateKeyPem ? "env" : "arquivo", presente: chavePresente }, "chave do Flow");
  if (!chavePresente) {
    app.log.warn("Sem a chave privada do Flow. A Meta não consegue verificar o endpoint até o arquivo existir.");
  }

  const whatsapp = whatsappDaApi(app.log);

  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => {
    done(null, body);
  });

  app.post("/flow", async (req, reply) => {
    const raw = req.body as Buffer;
    if (!assinaturaOk(raw, req.headers["x-hub-signature-256"] as string | undefined)) {
      return reply.code(432).send();
    }

    let chave: KeyObject;
    try {
      chave = chavePrivada();
    } catch (err) {
      app.log.error({ err }, "chave privada do Flow indisponível");
      return reply.code(421).send();
    }

    let decifrado: ReturnType<typeof decifrarPedido>;
    try {
      const envelope = JSON.parse(raw.toString("utf8")) as unknown;
      decifrado = decifrarPedido(envelope, chave);
    } catch (err) {
      app.log.warn({ err }, "pedido do Flow não decifrado");
      return reply.code(421).send();
    }

    const body = (decifrado.json ?? {}) as {
      action?: string;
      screen?: string;
      data?: unknown;
      flow_token?: string;
    };
    const responder = (resposta: unknown) => reply.type("text/plain").send(cifrarResposta(resposta, decifrado.aesKey, decifrado.iv));

    if (body.action === "ping" || (body.data && typeof body.data === "object" && "error" in body.data && body.data.error)) {
      const efeito = await tratarFluxo(body, estadoInicial(), catalogo(), body.flow_token ?? "", consultarViaCep);
      return responder(efeito.resposta);
    }

    const flowToken = body.flow_token?.trim() ?? "";
    if (!flowToken) return reply.code(427).send();

    let sessao;
    try {
      sessao = await obterOuCriarSessao(pool, flowToken, telefoneNoPedido(body, flowToken) ?? "preview");
    } catch (err) {
      if (err instanceof SessaoInvalida) return reply.code(427).send();
      throw err;
    }

    const dados = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? (body.data as Record<string, unknown>) : {};
    const step = typeof dados.step === "string" ? dados.step : "";
    const repetirConfirmacao =
      step === "CONFIRMAR" && sessao.fechadaEm != null && Date.now() - sessao.fechadaEm.getTime() < 30_000;
    const outroOrcamento = body.action === "INIT" || (sessao.fechadaEm != null && step === "CEP");
    if (outroOrcamento) {
      await reabrirSessao(pool, flowToken);
      sessao = { ...sessao, estado: estadoInicial(), quoteId: null, fechadaEm: null };
    }

    let efeito;
    try {
      efeito = await tratarFluxo(body, sessao.estado, catalogo(), flowToken, consultarViaCep, {
        repetirConfirmacao: repetirConfirmacao && !outroOrcamento,
      });
    } catch (err) {
      app.log.error({ err, screen: body.screen }, "flow não tratado");
      return responder({
        version: "3.0",
        screen: body.screen || "LOCAL",
        data: { error_message: "Não consegui continuar este orçamento. Tente de novo." },
      });
    }
    if (efeito.tipo === "protocolo" || efeito.tipo === "tela") {
      if (efeito.tipo === "tela") await salvarEstado(pool, flowToken, efeito.estado);
      return responder(efeito.resposta);
    }

    try {
      const gravado = await gravarPedido(pool, efeito.pedido, catalogo(), catalogoComVersao().versao.id, sessao.waId, {
        flowToken,
        estado: efeito.estado,
      });
      if (normalizarTelefone(sessao.waId)) {
        await vincularPedido(pool, gravado.id, sessao.waId, null).catch((err) => app.log.error({ err }, "cliente não vinculado"));
      }
      app.log.info({ pedido: gravado.number, id: gravado.id }, "pedido gravado");

      void confirmarPedido(pool, whatsapp, {
        id: gravado.id,
        number: gravado.number,
        waId: sessao.waId,
        modality: efeito.pedido.modalidade,
        totalCents: gravado.totalCents,
      }).catch((err) => app.log.error({ err }, "confirmação não enviada"));

      return responder(efeito.resposta(gravado.number));
    } catch (err) {
      app.log.error({ err }, "pedido do flow não gravado");
      const detalhe = err instanceof ErroOrcamento ? err.message : "Tente confirmar de novo.";
      return responder({
        version: "3.0",
        screen: "PROPOSTA",
        data: {
          error_message: `O pedido não foi salvo. ${detalhe}`,
          unidade_texto: "Tapetê",
          resumo: "O pedido não entrou no painel.",
          destaques: "",
          formas_pagamento: catalogo().formas_pagamento.map((f) => ({ id: f.id, title: f.nome, description: "" })),
          termos_url: catalogo().termos_url,
        },
      });
    }
  });
}
