import { useEffect, useState } from "react";
import { api, type Papel, type Usuario } from "./api";
import { Clientes } from "./paginas/Clientes";
import { Configuracoes } from "./paginas/Configuracoes";
import { Pedidos } from "./paginas/Pedidos";
import { Precos } from "./paginas/Precos";
import { Rede } from "./paginas/Rede";
import { Usuarios } from "./paginas/Usuarios";

const MENU = [
  { id: "pedidos", nome: "Pedidos", papeis: ["admin", "atendente", "operador"] },
  { id: "clientes", nome: "Clientes", papeis: ["admin", "atendente"] },
  { id: "cadastros/servicos", nome: "Tipos de serviço", papeis: ["admin"] },
  { id: "cadastros/usuarios", nome: "Usuários", papeis: ["admin"] },
  { id: "cadastros/rede", nome: "Rede", papeis: ["admin"] },
  { id: "configuracoes", nome: "Configurações", papeis: ["admin"] },
] as const;

type Pagina = (typeof MENU)[number]["id"];

function paginaDaUrl(): Pagina {
  const h = window.location.hash.slice(1);
  if (h === "pedidos" || h.startsWith("pedidos/") || h === "orcamentos" || h === "lavagem" || h === "secagem" || h === "relavagem" || h === "devolucao") {
    return "pedidos";
  }
  const ids = new Set<string>(MENU.map((item) => item.id));
  return ids.has(h) ? (h as Pagina) : "pedidos";
}

function rotulo(papel: Papel): string {
  if (papel === "admin") return "Administrador";
  if (papel === "operador") return "Operador";
  return "Atendente";
}

export function Painel({ usuario, onSair }: { usuario: Usuario; onSair: () => void }) {
  const [pagina, setPagina] = useState<Pagina>(paginaDaUrl);
  const [menuAberto, setMenuAberto] = useState(false);
  const podeEditar = usuario.role === "admin";
  const itens = MENU.filter((item) => (item.papeis as readonly string[]).includes(usuario.role));

  useEffect(() => {
    const ouvir = () => {
      setPagina(paginaDaUrl());
      setMenuAberto(false);
    };
    window.addEventListener("hashchange", ouvir);
    return () => window.removeEventListener("hashchange", ouvir);
  }, []);

  useEffect(() => {
    if (!itens.some((item) => item.id === pagina)) window.location.hash = "pedidos";
  }, [pagina, itens]);

  async function sair() {
    await api("/admin/api/logout", { method: "POST" }).catch(() => {});
    onSair();
  }

  return (
    <div className="painel">
      <aside className={menuAberto ? "menu aberto" : "menu"}>
        <div className="menu-marca">
          <img src={`${import.meta.env.BASE_URL}logo-claro.png`} alt="Tapetê" />
          <button type="button" className="menu-alternar" onClick={() => setMenuAberto((v) => !v)}>
            {menuAberto ? "Fechar" : "Menu"}
          </button>
        </div>
        <nav>
          <div className="menu-secao">
            {itens.map((item) => (
              <a key={item.id} href={`#${item.id}`} className={pagina === item.id ? "ativo" : undefined}>
                {item.nome}
              </a>
            ))}
          </div>
        </nav>
        <div className="menu-usuario">
          <div>
            <strong>{usuario.name}</strong>
            <small>{rotulo(usuario.role)}</small>
          </div>
          <button className="botao-sair" onClick={sair}>Sair</button>
        </div>
      </aside>

      <main className="painel-conteudo">
        {pagina === "pedidos" && <Pedidos podeCancelar={usuario.role !== "operador"} podeEtiquetar={usuario.role !== "operador"} />}
        {pagina === "clientes" && <Clientes />}
        {pagina === "cadastros/servicos" && <Precos podeEditar={podeEditar} />}
        {pagina === "cadastros/usuarios" && <Usuarios podeEditar={podeEditar} usuarioId={usuario.id} />}
        {pagina === "cadastros/rede" && <Rede />}
        {pagina === "configuracoes" && <Configuracoes podeEditar={podeEditar} />}
      </main>
    </div>
  );
}
