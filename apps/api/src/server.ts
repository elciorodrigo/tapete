import { existsSync } from "node:fs";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import Fastify from "fastify";
import { rotasAuth } from "./admin/auth.js";
import { rotasCadastros } from "./admin/cadastros.js";
import { rotasOperacao } from "./admin/operacao.js";
import { rotasPedidos } from "./admin/pedidos.js";
import { rotasPrecos } from "./admin/precos.js";
import { carregarCatalogo, catalogo } from "./catalogo.js";
import { config } from "./config.js";
import { pool } from "./db.js";
import { rotasFlow } from "./flow/rota.js";
import { rotasWebhook } from "./whatsapp/webhook.js";
import { migrar } from "./migracoes.js";

const app = Fastify({ logger: true, trustProxy: true, bodyLimit: 8 * 1024 * 1024 });

const aplicadas = await migrar(pool);
if (aplicadas.length) app.log.info({ aplicadas }, "migrações aplicadas");
await carregarCatalogo(config.precosPath, app.log);

await app.register(cors, {
  origin: config.webOrigins,
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
});
await app.register(cookie);
await app.register(rotasAuth);
await app.register(rotasPrecos);
await app.register(rotasPedidos);
await app.register(rotasOperacao);
await app.register(rotasCadastros);
await app.register(rotasWebhook);
await app.register(rotasFlow);

app.get("/", async () => ({ servico: "tapete-api" }));

app.get("/health", async (_req, reply) => {
  const unidades = catalogo().unidades.length;
  try {
    await pool.query("select 1");
    return {
      status: "ok",
      db: "ok",
      unidades,
      mode: config.flowMode,
      flow_chave: Boolean(config.flowPrivateKeyPem) || existsSync(config.flowPrivateKeyPath),
    };
  } catch (err) {
    app.log.error(err);
    return reply.code(503).send({ status: "erro", db: "indisponivel", unidades });
  }
});

const shutdown = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await app.listen({ host: "0.0.0.0", port: config.port });
