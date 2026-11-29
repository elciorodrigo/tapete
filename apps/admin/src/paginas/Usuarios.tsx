import { useEffect, useState } from "react";
import { api } from "../api";
import { dataHora } from "../formato";

type Perfil = "admin" | "atendente" | "operador";

type UsuarioPainel = {
  id: number;
  nome: string;
  email: string;
  perfil: Perfil;
  papel: string;
  ativo: boolean;
  ultimo_acesso: string | null;
};

type SenhaNova = { nome: string; email: string; senha: string };

export function Usuarios({ podeEditar, usuarioId }: { podeEditar: boolean; usuarioId: number }) {
  const [usuarios, setUsuarios] = useState<UsuarioPainel[] | null>(null);
  const [erro, setErro] = useState("");
  const [novo, setNovo] = useState(false);
  const [nome, setNome] = useState("");
  const [email, setEmail] = useState("");
  const [perfil, setPerfil] = useState<Perfil>("atendente");
  const [senha, setSenha] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [senhaNova, setSenhaNova] = useState<SenhaNova | null>(null);

  function carregar() {
    api("/admin/api/usuarios")
      .then(async (res) => {
        if (!res.ok) throw new Error("Não foi possível carregar os usuários.");
        const json = (await res.json()) as { usuarios: UsuarioPainel[] };
        setUsuarios(json.usuarios);
      })
      .catch((e: Error) => setErro(e.message));
  }

  useEffect(() => {
    carregar();
  }, []);

  async function criar() {
    setErro("");
    setSalvando(true);
    const res = await api("/admin/api/usuarios", {
      method: "POST",
      body: JSON.stringify({ nome, email, perfil, senha }),
    });
    const json = (await res.json().catch(() => ({}))) as { erro?: string; nome?: string; email?: string; senha?: string };
    setSalvando(false);
    if (!res.ok || !json.senha) {
      setErro(json.erro || "Não foi possível criar o usuário.");
      return;
    }
    setSenhaNova({ nome: json.nome || nome, email: json.email || email, senha: json.senha });
    setNome("");
    setEmail("");
    setPerfil("atendente");
    setSenha("");
    setNovo(false);
    carregar();
  }

  async function alterar(usuario: UsuarioPainel, corpo: { ativo?: boolean; perfil?: Perfil; gerar_senha?: boolean }) {
    setErro("");
    if (corpo.ativo === false && !confirm(`Desativar o acesso de ${usuario.nome}?`)) return;
    if (corpo.gerar_senha && !confirm(`Gerar uma senha nova para ${usuario.nome}? A senha atual deixa de valer.`)) return;
    setSalvando(true);
    const res = await api(`/admin/api/usuarios/${usuario.id}`, { method: "PATCH", body: JSON.stringify(corpo) });
    const json = (await res.json().catch(() => ({}))) as { erro?: string; senha?: string | null };
    setSalvando(false);
    if (!res.ok) {
      setErro(json.erro || "Não foi possível salvar.");
      carregar();
      return;
    }
    if (json.senha) setSenhaNova({ nome: usuario.nome, email: usuario.email, senha: json.senha });
    carregar();
  }

  return (
    <>
      <header className="pagina-topo">
        <div>
          <h1>Usuários</h1>
          <p className="descricao">Atendente cuida do orçamento e da devolução. Operador lava, seca e fotografa o tapete.</p>
        </div>
        {podeEditar && (
          <div className="pagina-acoes">
            <button type="button" className={novo ? "botao-secundario" : undefined} onClick={() => setNovo((v) => !v)}>
              {novo ? "Fechar" : "Novo usuário"}
            </button>
          </div>
        )}
      </header>
      {senhaNova && (
        <div className="aviso aviso-ok">
          <p>Senha de {senhaNova.nome}</p>
          <p className="senha-gerada">{senhaNova.senha}</p>
          <p>E-mail {senhaNova.email}. Anote agora: esta senha não aparece de novo.</p>
        </div>
      )}
      {novo && (
        <form
          className="bloco"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            void criar();
          }}
        >
          <div className="grade-campos">
            <label>
              Nome
              <input value={nome} onChange={(e) => setNome(e.target.value)} required />
            </label>
            <label>
              E-mail
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <label>
              Papel
              <select value={perfil} onChange={(e) => setPerfil(e.target.value as Perfil)}>
                <option value="atendente">Atendente</option>
                <option value="operador">Operador</option>
                <option value="admin">Administrador</option>
              </select>
            </label>
            <label>
              Senha
              <input
                value={senha}
                autoComplete="new-password"
                placeholder="Em branco, o sistema gera"
                onChange={(e) => setSenha(e.target.value)}
              />
            </label>
          </div>
          <button type="submit" disabled={salvando}>Criar usuário</button>
        </form>
      )}
      {erro && <p className="erro">{erro}</p>}
      {usuarios === null && !erro && <p>Carregando…</p>}
      {usuarios?.length === 0 && (
        <div className="vazio">
          <p className="vazio-titulo">Nenhum usuário cadastrado</p>
        </div>
      )}
      {!!usuarios?.length && (
        <div className="bloco bloco-tabela">
          <table className="tabela">
            <thead>
              <tr>
                <th>Nome</th>
                <th>E-mail</th>
                <th>Papel</th>
                <th>Último acesso</th>
                {podeEditar && <th></th>}
              </tr>
            </thead>
            <tbody>
              {usuarios.map((u) => (
                <tr key={u.id}>
                  <td>
                    {u.nome}
                    {!u.ativo && <small className="pedido-detalhe">Inativo</small>}
                  </td>
                  <td>{u.email}</td>
                  <td>
                    {podeEditar ? (
                      <select
                        value={u.perfil}
                        disabled={salvando}
                        onChange={(e) => void alterar(u, { perfil: e.target.value as Perfil })}
                      >
                        <option value="atendente">Atendente</option>
                        <option value="operador">Operador</option>
                        <option value="admin">Administrador</option>
                      </select>
                    ) : (
                      u.papel
                    )}
                  </td>
                  <td>{u.ultimo_acesso ? dataHora(u.ultimo_acesso) : "Nunca entrou"}</td>
                  {podeEditar && (
                    <td>
                      <div className="acoes-pedido">
                        {u.id !== Number(usuarioId) && (
                          <button type="button" className="botao-secundario" disabled={salvando} onClick={() => void alterar(u, { ativo: !u.ativo })}>
                            {u.ativo ? "Desativar" : "Ativar"}
                          </button>
                        )}
                        <button type="button" className="botao-secundario" disabled={salvando} onClick={() => void alterar(u, { gerar_senha: true })}>
                          Nova senha
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
