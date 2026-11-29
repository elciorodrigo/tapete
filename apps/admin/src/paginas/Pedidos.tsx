import { useEffect, useState } from "react";
import { api, urlApi } from "../api";
import { centavosBRL, dataHora } from "../formato";

type Pedido = {
  id: number;
  numero: string;
  cliente: string;
  contato: string | null;
  telefone: string;
  modalidade: string;
  pagamento: string | null;
  status: string;
  total_cents: number;
  criado_em: string;
  resumo: string;
  endereco: string;
  etapa_id: number | null;
  etapa: string;
  cancelado: boolean;
};

type Etapa = { id: number; nome: string; mensagem: string };

type ItemPedido = { nome: string; medidas: string; adicionais: string; valor_cents: number };

type EventoPedido = { de: string | null; para: string; motivo?: string | null; em: string; por: string | null };

type PecaPedido = {
  id: number;
  etiqueta: string;
  nome: string;
  medidas: string;
  fase: string;
  problema: string;
  relavagens: number;
  fotos: number[];
};

async function comprimir(arquivo: File): Promise<string> {
  const bitmap = await createImageBitmap(arquivo);
  const escala = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * escala));
  canvas.height = Math.max(1, Math.round(bitmap.height * escala));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Não foi possível preparar a foto.");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.72));
  if (!blob) throw new Error("Não foi possível preparar a foto.");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binario = "";
  for (const byte of bytes) binario += String.fromCharCode(byte);
  return `data:image/jpeg;base64,${btoa(binario)}`;
}

type Detalhe = Pedido & {
  unidade: string;
  periodo: string | null;
  itens: ItemPedido[];
  pecas: PecaPedido[];
  subtotal_cents: number;
  taxa_cents: number;
  ajuste_cents: number;
  eventos: EventoPedido[];
  etapas: Etapa[];
};

const MODALIDADE: Record<string, string> = { coleta: "Coleta", balcao: "Retirada na loja" };
const PAGAMENTO: Record<string, string> = { pix: "Pix", cartao: "Cartão" };
const PERIODO: Record<string, string> = { qualquer: "Tanto faz", manha: "Manhã", tarde: "Tarde" };
const ANTIGOS: Record<string, string> = {
  NOVO: "Novo",
  CONFIRMADO: "Confirmado",
  COLETA_AGENDADA: "Coleta agendada",
  COLETADO: "Coletado",
  EM_LAVAGEM: "Em lavagem",
  EM_SECAGEM: "Em secagem",
  PRONTO: "Pronto",
  EM_ROTA: "Em rota de entrega",
  ENTREGUE: "Entregue",
  CANCELADO: "Cancelado",
};

function idDaUrl(): number | null {
  const id = Number(window.location.hash.match(/^#pedidos\/(\d+)$/)?.[1]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function nomeEvento(status: string): string {
  return ANTIGOS[status] ?? status;
}

function telefoneVisivel(telefone: string): string {
  const d = telefone.replace(/\D/g, "");
  if (d.length === 13 && d.startsWith("55")) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`;
  if (d.length === 12 && d.startsWith("55")) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`;
  return telefone;
}

export function Pedidos({ podeCancelar, podeEtiquetar }: { podeCancelar: boolean; podeEtiquetar: boolean }) {
  const [pedidoId, setPedidoId] = useState<number | null>(idDaUrl);
  const [pedidos, setPedidos] = useState<Pedido[] | null>(null);
  const [etapas, setEtapas] = useState<Etapa[]>([]);
  const [filtro, setFiltro] = useState<number | "todos" | "novos">("todos");
  const [erro, setErro] = useState("");

  useEffect(() => {
    const ouvir = () => setPedidoId(idDaUrl());
    window.addEventListener("hashchange", ouvir);
    return () => window.removeEventListener("hashchange", ouvir);
  }, []);

  useEffect(() => {
    if (pedidoId) return;
    let ativo = true;
    async function carregar() {
      try {
        const res = await api("/admin/api/pedidos");
        if (!res.ok) throw new Error("Não foi possível carregar os pedidos.");
        const json = (await res.json()) as { pedidos: Pedido[] };
        if (!ativo) return;
        setPedidos(json.pedidos);
        setErro("");
      } catch (e) {
        if (ativo) setErro(e instanceof Error ? e.message : "Não foi possível carregar os pedidos.");
      }
    }
    void carregar();
    api("/admin/api/configuracoes")
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as { etapas: Etapa[] };
        if (ativo) setEtapas(json.etapas);
      })
      .catch(() => {});
    const timer = window.setInterval(() => void carregar(), 10000);
    window.addEventListener("focus", carregar);
    return () => {
      ativo = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", carregar);
    };
  }, [pedidoId]);

  if (pedidoId) {
    return (
      <DetalhePedido
        id={pedidoId}
        podeCancelar={podeCancelar}
        podeEtiquetar={podeEtiquetar}
        onAtualizado={(info) => setPedidos((atual) => atual?.map((p) => (p.id === pedidoId ? { ...p, ...info } : p)) ?? null)}
      />
    );
  }

  return (
    <>
      <header className="pagina-topo">
        <div>
          <h1>Pedidos</h1>
          <p className="descricao">O orçamento do WhatsApp vira um pedido. A etapa dele se edita em Configurações.</p>
        </div>
      </header>
      <div className="filtros">
        <button type="button" className={filtro === "todos" ? "ativo" : "botao-secundario"} onClick={() => setFiltro("todos")}>Todos</button>
        <button type="button" className={filtro === "novos" ? "ativo" : "botao-secundario"} onClick={() => setFiltro("novos")}>Novos</button>
        {etapas.map((etapa) => (
          <button key={etapa.id} type="button" className={filtro === etapa.id ? "ativo" : "botao-secundario"} onClick={() => setFiltro(etapa.id)}>
            {etapa.nome}
          </button>
        ))}
      </div>
      {erro && <p className="erro">{erro}</p>}
      {pedidos === null && !erro && <p>Carregando…</p>}
      {pedidos?.length === 0 && (
        <div className="vazio">
          <p className="vazio-titulo">Nenhum pedido ainda</p>
          <p>Quando o cliente terminar o orçamento no WhatsApp, ele aparece aqui.</p>
        </div>
      )}
      {!!pedidos?.length && pedidos.filter((p) => filtro === "todos" || (filtro === "novos" ? p.etapa_id == null && !p.cancelado : p.etapa_id === filtro)).length === 0 && (
        <div className="vazio">
          <p className="vazio-titulo">Nada nesta fila</p>
        </div>
      )}
      <div className="lista-pedidos">
        {pedidos?.filter((p) => filtro === "todos" || (filtro === "novos" ? p.etapa_id == null && !p.cancelado : p.etapa_id === filtro)).map((p) => (
          <a className="cartao-pedido" key={p.id} href={`#pedidos/${p.id}`}>
            <div className="cartao-pedido-topo">
              <strong>{p.numero}</strong>
              <span className="pedido-status">{p.etapa}</span>
            </div>
            <span>{p.contato || p.cliente}</span>
            <small>{p.resumo || "Sem tapete"} · {centavosBRL(p.total_cents)} · {dataHora(p.criado_em)}</small>
          </a>
        ))}
      </div>
    </>
  );
}

function DetalhePedido({
  id,
  podeCancelar,
  podeEtiquetar,
  onAtualizado,
}: {
  id: number;
  podeCancelar: boolean;
  podeEtiquetar: boolean;
  onAtualizado: (info: { etapa_id: number | null; etapa: string; cancelado: boolean }) => void;
}) {
  const [pedido, setPedido] = useState<Detalhe | null>(null);
  const [erro, setErro] = useState("");
  const [aviso, setAviso] = useState("");
  const [avisoOk, setAvisoOk] = useState(true);
  const [mudando, setMudando] = useState(false);
  const [etiquetando, setEtiquetando] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [voltar, setVoltar] = useState(false);

  useEffect(() => {
    let ativo = true;
    setPedido(null);
    setErro("");
    setAviso("");
    api(`/admin/api/pedidos/${id}`)
      .then(async (res) => {
        if (!res.ok) throw new Error("Pedido não encontrado.");
        const json = (await res.json()) as Detalhe;
        if (!ativo) return;
        setPedido(json);
      })
      .catch((e: Error) => {
        if (ativo) setErro(e.message);
      });
    return () => {
      ativo = false;
    };
  }, [id]);

  async function mudarEtapa(corpo: { etapa_id: number; voltar?: boolean; motivo?: string } | { cancelar: true }) {
    if (!pedido) return;
    setMudando(true);
    setAviso("");
    const res = await api(`/admin/api/pedidos/${pedido.id}`, { method: "PATCH", body: JSON.stringify(corpo) });
    const json = (await res.json().catch(() => ({}))) as {
      etapa_id?: number | null;
      etapa?: string;
      cancelado?: boolean;
      aviso?: string | null;
      erro?: string;
    };
    setMudando(false);
    if (!res.ok || json.etapa == null || json.cancelado == null) {
      setAvisoOk(false);
      setAviso(json.erro || "Não foi possível mudar a etapa.");
      return;
    }
    const info = { etapa_id: json.etapa_id ?? null, etapa: json.etapa, cancelado: json.cancelado };
    setPedido({
      ...pedido,
      ...info,
      eventos: [...pedido.eventos, {
        de: pedido.etapa,
        para: info.etapa,
        motivo: "voltar" in corpo ? corpo.motivo : null,
        em: new Date().toISOString(),
        por: null,
      }],
    });
    onAtualizado(info);
    const falhaWhats = json.aviso && !json.aviso.includes("não configurado") ? json.aviso : "";
    setAvisoOk(!falhaWhats);
    setMotivo("");
    setVoltar(false);
    setAviso(falhaWhats || ("cancelar" in corpo ? "Pedido cancelado." : "Etapa atualizada."));
  }

  async function enviarFoto(peca: PecaPedido, arquivo: File) {
    if (!pedido) return;
    setMudando(true);
    setAviso("");
    try {
      const imagem = await comprimir(arquivo);
      const res = await api(`/admin/api/pecas/${peca.id}/fotos`, { method: "POST", body: JSON.stringify({ imagem }) });
      const json = (await res.json().catch(() => ({}))) as { id?: number; erro?: string };
      if (!res.ok || !json.id) throw new Error(json.erro || "Não foi possível guardar a foto.");
      setPedido({
        ...pedido,
        pecas: pedido.pecas.map((item) => (item.id === peca.id ? { ...item, fotos: [...item.fotos, json.id!] } : item)),
      });
    } catch (e) {
      setAvisoOk(false);
      setAviso(e instanceof Error ? e.message : "Não foi possível guardar a foto.");
    } finally {
      setMudando(false);
    }
  }

  async function etiquetar() {
    if (!pedido) return;
    setEtiquetando(true);
    setAviso("");
    const res = await api(`/admin/api/pedidos/${pedido.id}/etiquetar`, { method: "POST" });
    const json = (await res.json().catch(() => ({}))) as {
      pecas?: PecaPedido[];
      aviso?: string | null;
      erro?: string;
      etapa_id?: number | null;
      etapa?: string;
    };
    setEtiquetando(false);
    if (!res.ok || !json.pecas) {
      setAvisoOk(false);
      setAviso(json.erro || "Não foi possível gerar as etiquetas.");
      return;
    }
    const etapa = json.etapa || pedido.etapas[0]?.nome || pedido.etapa;
    const etapaId = json.etapa_id ?? pedido.etapas[0]?.id ?? pedido.etapa_id;
    setPedido({ ...pedido, pecas: json.pecas, etapa, etapa_id: etapaId });
    onAtualizado({ etapa_id: etapaId, etapa, cancelado: false });
    const falhaWhats = json.aviso && !json.aviso.includes("não configurado") ? json.aviso : "";
    setAvisoOk(!falhaWhats);
    setAviso(falhaWhats || "Etiquetas geradas. O pedido entrou na primeira etapa.");
  }

  if (erro) {
    return (
      <>
        <a className="ver-pedido" href="#pedidos">Voltar para a lista</a>
        <h1>Pedido</h1>
        <p className="erro">{erro}</p>
      </>
    );
  }

  if (!pedido) return <p>Carregando…</p>;

  const total = centavosBRL(pedido.total_cents);
  const nome = pedido.contato || pedido.cliente;
  const telefone = pedido.telefone === "preview" ? "" : telefoneVisivel(pedido.telefone);

  return (
    <div className="pedido-pagina">
      <a className="pedido-voltar" href="#pedidos">Pedidos</a>

      <header className="pedido-topo">
        <div>
          <p className="pedido-kicker">{dataHora(pedido.criado_em)} · {pedido.unidade}</p>
          <h1>{pedido.numero}</h1>
          <p className="pedido-sub">
            {MODALIDADE[pedido.modalidade] ?? pedido.modalidade}
            {pedido.periodo ? ` · ${PERIODO[pedido.periodo] ?? pedido.periodo}` : ""}
            {pedido.pagamento ? ` · ${PAGAMENTO[pedido.pagamento] ?? pedido.pagamento}` : ""}
          </p>
        </div>
        <div className="pedido-topo-valor">
          <span>Total</span>
          <strong>{total}</strong>
          <span className="pedido-status">{pedido.etapa}</span>
        </div>
      </header>

      {pedido.cancelado ? (
        <p className="pedido-cancelado">Pedido cancelado</p>
      ) : (
        <ol className="trilha">
          {pedido.etapas.map((etapa, i) => {
            const indice = pedido.etapas.findIndex((item) => item.id === pedido.etapa_id);
            return (
              <li key={etapa.id} className={indice >= 0 && i < indice ? "feita" : i === indice ? "atual" : undefined}>
                {etapa.nome}
              </li>
            );
          })}
        </ol>
      )}

      <div className="pedido-grade">
        <section className="bloco">
          <h2>Etiquetas</h2>
          {pedido.pecas.length === 0 ? (
            <>
              <p className="descricao">O número interno é {pedido.numero}. Cada tapete recebe uma etiqueta e o pedido entra na primeira etapa.</p>
              {podeEtiquetar && (
              <button type="button" disabled={etiquetando || pedido.cancelado} onClick={() => void etiquetar()}>
                {etiquetando ? "Gerando…" : "Gerar etiquetas"}
              </button>
              )}
            </>
          ) : (
            <ul className="lista-pecas">
              {pedido.pecas.map((peca) => (
                <li key={peca.id}>
                  <strong className="etiqueta-codigo">{peca.etiqueta}</strong>
                  <span>{peca.nome}{peca.medidas ? ` · ${peca.medidas}` : ""}</span>
                  {peca.fotos.length > 0 && (
                    <div className="fotos">
                      {peca.fotos.map((foto) => (
                        <img key={foto} src={urlApi(`/admin/api/pecas/${peca.id}/fotos/${foto}`)} alt="" />
                      ))}
                    </div>
                  )}
                  <label className="botao-foto">
                    Tirar foto
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      disabled={mudando}
                      onChange={(e) => {
                        const arquivo = e.target.files?.[0];
                        e.target.value = "";
                        if (arquivo) void enviarFoto(peca, arquivo);
                      }}
                    />
                  </label>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="bloco">
          <h2>Tapetes</h2>
          <table className="tabela">
            <thead>
              <tr>
                <th>Item</th>
                <th>Valor</th>
              </tr>
            </thead>
            <tbody>
              {pedido.itens.map((item, i) => (
                <tr key={`${item.nome}-${i}`}>
                  <td>
                    {item.nome}
                    {item.medidas && <small className="pedido-detalhe">{item.medidas}</small>}
                    {item.adicionais && <small className="pedido-detalhe">{item.adicionais}</small>}
                  </td>
                  <td>{centavosBRL(item.valor_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="totais">
            <div><span>Subtotal</span><span>{centavosBRL(pedido.subtotal_cents)}</span></div>
            {pedido.taxa_cents > 0 && <div><span>Coleta</span><span>{centavosBRL(pedido.taxa_cents)}</span></div>}
            {pedido.ajuste_cents > 0 && <div><span>Pedido mínimo</span><span>{centavosBRL(pedido.ajuste_cents)}</span></div>}
            <div className="total"><span>Total</span><span>{total}</span></div>
          </div>
        </section>

        <aside className="pedido-lateral">
          <section className="bloco">
            <h2>Cliente</h2>
            <p className="pedido-pessoa">{nome}</p>
            {pedido.contato && pedido.contato !== pedido.cliente && <p className="pedido-linha"><span>Nome no pedido</span>{pedido.cliente}</p>}
            <p className="pedido-linha">
              <span>WhatsApp</span>
              {telefone || "O número chega quando o WhatsApp confirmar o contato"}
            </p>
            <p className="pedido-linha"><span>Endereço</span>{pedido.endereco || "Retirada na loja"}</p>
          </section>

          <section className="bloco pedido-acao">
            <h2>Etapa</h2>
            {!pedido.cancelado && pedido.etapas.length > 0 && (
              <>
                {(() => {
                  const indice = pedido.etapas.findIndex((item) => item.id === pedido.etapa_id);
                  const proxima = pedido.etapas[indice + 1];
                  const anterior = indice > 0 ? pedido.etapas[indice - 1] : undefined;
                  return (
                    <>
                      {proxima && (
                        <button type="button" disabled={mudando} onClick={() => void mudarEtapa({ etapa_id: proxima.id })}>
                          Passar para {proxima.nome}
                        </button>
                      )}
                      {anterior && !voltar && (
                        <button type="button" className="botao-secundario" disabled={mudando} onClick={() => setVoltar(true)}>
                          Voltar para {anterior.nome}
                        </button>
                      )}
                      {anterior && voltar && (
                        <div className="relavar">
                          <label>
                            O que aconteceu
                            <input value={motivo} placeholder="Mancha, cheiro, fio solto…" onChange={(e) => setMotivo(e.target.value)} />
                          </label>
                          <button
                            type="button"
                            className="botao-secundario"
                            disabled={mudando}
                            onClick={() => void mudarEtapa({ etapa_id: anterior.id, voltar: true, motivo })}
                          >
                            Confirmar volta
                          </button>
                        </div>
                      )}
                    </>
                  );
                })()}
              </>
            )}
            {aviso && <p className={avisoOk ? "pedido-ok" : "erro"}>{aviso}</p>}
            {podeCancelar && !pedido.cancelado && (
              <button type="button" className="botao-perigo" disabled={mudando} onClick={() => mudarEtapa({ cancelar: true })}>
                Cancelar pedido
              </button>
            )}
            {pedido.eventos.length > 0 && (
              <ul className="historico">
                {pedido.eventos.map((evento, i) => (
                  <li key={`${evento.em}-${i}`}>
                    <span>
                      {nomeEvento(evento.para)}
                      {evento.motivo ? <em className="motivo-etapa">{evento.motivo}</em> : null}
                    </span>
                    <small>{dataHora(evento.em)}{evento.por ? ` · ${evento.por}` : ""}</small>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
