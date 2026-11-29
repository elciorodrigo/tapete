import type { Pool } from "pg";

const MIGRACOES: { id: string; sql: string }[] = [
  {
    id: "001_admin",
    sql: `
      create table admin_users (
        id              bigserial primary key,
        name            text not null,
        email           text not null unique,
        password_hash   text not null,
        role            text not null default 'atendente' check (role in ('admin', 'atendente')),
        active          boolean not null default true,
        failed_attempts int not null default 0,
        locked_until    timestamptz,
        last_login_at   timestamptz,
        created_at      timestamptz not null default now()
      );

      create table admin_sessions (
        token_hash  text primary key,
        user_id     bigint not null references admin_users(id) on delete cascade,
        expires_at  timestamptz not null,
        ip          text,
        user_agent  text,
        created_at  timestamptz not null default now()
      );
      create index admin_sessions_user_id on admin_sessions(user_id);
    `,
  },
  {
    id: "002_catalogo",
    sql: `
      create table catalog_versions (
        id          bigserial primary key,
        data        jsonb not null,
        created_by  bigint references admin_users(id) on delete set null,
        created_at  timestamptz not null default now()
      );
    `,
  },
  {
    id: "003_pedidos_whatsapp",
    sql: `
      create table contacts (
        wa_id            text primary key,
        profile_name     text,
        last_inbound_at  timestamptz,
        created_at       timestamptz not null default now(),
        updated_at       timestamptz not null default now()
      );

      create table inbound_messages (
        wamid       text primary key,
        wa_id       text not null,
        type        text not null,
        created_at  timestamptz not null default now()
      );

      create table quotes (
        id                    bigserial primary key,
        number                text generated always as ('TP-' || lpad(id::text, 6, '0')) stored unique,
        channel               text not null default 'WHATSAPP',
        wa_id                 text not null,
        customer_name         text not null,
        unit_id               text not null,
        modality              text not null check (modality in ('coleta', 'balcao')),
        address               jsonb,
        period                text,
        payment_method        text,
        items                 jsonb not null,
        subtotal_cents        int not null,
        delivery_fee_cents    int not null,
        minimum_adjust_cents  int not null,
        total_cents           int not null,
        catalog_version_id    bigint references catalog_versions(id),
        terms_version         text not null,
        terms_url             text not null,
        terms_accepted_at     timestamptz not null,
        status                text not null default 'NOVO',
        created_at            timestamptz not null default now(),
        updated_at            timestamptz not null default now()
      );
      create index quotes_status on quotes(status);
      create index quotes_wa_id on quotes(wa_id);

      create table flow_sessions (
        id          bigserial primary key,
        flow_token  text not null unique,
        wa_id       text not null,
        state       jsonb not null default '{"itens": []}',
        quote_id    bigint references quotes(id),
        expires_at  timestamptz not null,
        closed_at   timestamptz,
        created_at  timestamptz not null default now(),
        updated_at  timestamptz not null default now()
      );

      create table order_events (
        id           bigserial primary key,
        quote_id     bigint not null references quotes(id) on delete cascade,
        from_status  text,
        to_status    text not null,
        user_id      bigint references admin_users(id) on delete set null,
        notify       boolean not null default false,
        message      text,
        created_at   timestamptz not null default now()
      );
      create index order_events_quote_id on order_events(quote_id);

      create table outbound_messages (
        id          bigserial primary key,
        quote_id    bigint references quotes(id) on delete set null,
        wa_id       text not null,
        kind        text not null check (kind in ('text', 'template', 'interactive')),
        content     jsonb not null,
        wamid       text unique,
        status      text not null check (status in ('sent', 'delivered', 'read', 'failed')),
        error       text,
        created_at  timestamptz not null default now(),
        updated_at  timestamptz not null default now()
      );
      create index outbound_messages_quote_id on outbound_messages(quote_id);
    `,
  },
  {
    id: "004_mensagens_etapa",
    sql: `
      alter table quotes add column confirmation_sent_at timestamptz;

      create table message_templates (
        key         text primary key,
        body        text not null,
        updated_at  timestamptz not null default now()
      );

      insert into message_templates (key, body) values
        ('confirmacao', 'Pedido {numero} recebido. Total estimado {total}. Nossa equipe confirma o valor e combina o pagamento por aqui.'),
        ('coleta', 'Boas notícias, seu tapete já está selecionado para coleta.'),
        ('lavagem', 'Oi, passei para te informar que o seu tapete entrou em lavagem.'),
        ('secagem', 'Oi, passei para te informar que o seu tapete entrou em secagem.'),
        ('rota', 'Oi, passei para te informar que o seu tapete está em rota de entrega.');
    `,
  },
  {
    id: "005_mensagem_confirmacao",
    sql: `
      insert into message_templates (key, body) values
        ('confirmacao', 'Pedido {numero} recebido. Total estimado {total}. Nossa equipe confirma o valor e combina o pagamento por aqui.')
      on conflict (key) do nothing;
    `,
  },
  {
    id: "006_clientes",
    sql: `
      create table clientes (
        id          bigserial primary key,
        wa_id       text not null unique,
        nome        text,
        created_at  timestamptz not null default now(),
        updated_at  timestamptz not null default now()
      );

      alter table quotes add column cliente_id bigint references clientes(id);
      create index quotes_cliente_id on quotes(cliente_id);
    `,
  },
  {
    id: "007_etapas",
    sql: `
      create table etapas (
        id        bigserial primary key,
        nome      text not null,
        mensagem  text not null default '',
        posicao   int not null
      );

      insert into etapas (nome, mensagem, posicao)
      select 'Coleta agendada', coalesce((select body from message_templates where key = 'coleta'), 'Boas notícias, seu tapete já está selecionado para coleta.'), 1
      union all
      select 'Em lavagem', coalesce((select body from message_templates where key = 'lavagem'), 'Oi, passei para te informar que o seu tapete entrou em lavagem.'), 2
      union all
      select 'Em secagem', coalesce((select body from message_templates where key = 'secagem'), 'Oi, passei para te informar que o seu tapete entrou em secagem.'), 3
      union all
      select 'Em rota de entrega', coalesce((select body from message_templates where key = 'rota'), 'Oi, passei para te informar que o seu tapete está em rota de entrega.'), 4;

      alter table quotes add column etapa_id bigint references etapas(id);

      update quotes q
         set etapa_id = e.id
        from etapas e
       where (q.status = 'COLETA_AGENDADA' and e.posicao = 1)
          or (q.status in ('COLETADO', 'EM_LAVAGEM') and e.posicao = 2)
          or (q.status = 'EM_SECAGEM' and e.posicao = 3)
          or (q.status in ('PRONTO', 'EM_ROTA', 'ENTREGUE') and e.posicao = 4);
    `,
  },
  {
    id: "008_configuracoes",
    sql: `
      create table configuracao_grupos (
        id          text primary key,
        nome        text not null,
        descricao   text not null default '',
        editor      text not null default 'campos',
        posicao     int not null
      );

      create table configuracoes (
        chave       text primary key,
        grupo       text not null references configuracao_grupos(id),
        rotulo      text not null,
        tipo        text not null check (tipo in ('texto', 'texto_longo', 'numero', 'booleano')),
        valor       jsonb not null,
        ajuda       text not null default '',
        posicao     int not null,
        updated_at  timestamptz not null default now()
      );

      insert into configuracao_grupos (id, nome, descricao, editor, posicao) values
        ('whatsapp', 'WhatsApp', 'Textos e opções enviados ao cliente.', 'campos', 1),
        ('etapas', 'Etapas do pedido', 'Crie, apague e ordene as etapas. Cada uma pode ter a própria mensagem.', 'etapas', 2);

      insert into configuracoes (chave, grupo, rotulo, tipo, valor, ajuda, posicao)
      select
        'confirmacao',
        'whatsapp',
        'Confirmação do orçamento',
        'texto_longo',
        to_jsonb(coalesce(
          (select body from message_templates where key = 'confirmacao'),
          'Pedido {numero} recebido. Total estimado {total}. Nossa equipe confirma o valor e combina o pagamento por aqui.'
        )),
        'Enviada quando o cliente termina o orçamento no WhatsApp. Use {numero} e {total}.',
        1;
    `,
  },
  {
    id: "009_cadastro_clientes",
    sql: `
      alter table clientes alter column wa_id drop not null;

      create table origens (
        id          bigserial primary key,
        nome        text not null unique,
        ativo       boolean not null default true,
        created_at  timestamptz not null default now()
      );

      do $$
      declare
        r record;
        novo bigint;
      begin
        for r in
          select id, wa_id, customer_name from quotes where cliente_id is null order by id
        loop
          if r.wa_id is not null and r.wa_id <> 'preview' then
            insert into clientes (wa_id, nome) values (r.wa_id, r.customer_name)
            on conflict (wa_id) do update
              set nome = coalesce(clientes.nome, excluded.nome), updated_at = now()
            returning id into novo;
          else
            insert into clientes (nome) values (r.customer_name) returning id into novo;
          end if;
          update quotes set cliente_id = novo where id = r.id;
        end loop;
      end $$;
    `,
  },
  {
    id: "010_operacao",
    sql: `
      do $$
      declare nome text;
      begin
        select conname into nome
          from pg_constraint
         where conrelid = 'admin_users'::regclass
           and contype = 'c'
           and pg_get_constraintdef(oid) like '%role%';
        if nome is not null then
          execute format('alter table admin_users drop constraint %I', nome);
        end if;
      end $$;

      alter table admin_users
        add constraint admin_users_role_check check (role in ('admin', 'atendente', 'operador'));

      create table pecas (
        id          bigserial primary key,
        quote_id    bigint not null references quotes(id) on delete cascade,
        indice      int not null,
        etiqueta    text not null unique,
        nome        text not null,
        medidas     text not null default '',
        fase        text not null check (fase in ('lavagem', 'secagem', 'relavagem', 'pronta', 'devolvida')),
        problema    text not null default '',
        relavagens  int not null default 0,
        updated_at  timestamptz not null default now(),
        unique (quote_id, indice)
      );
      create index pecas_fase on pecas(fase);

      create table peca_fotos (
        id          bigserial primary key,
        peca_id     bigint not null references pecas(id) on delete cascade,
        fase        text not null,
        mime        text not null,
        bytes       bytea not null,
        created_at  timestamptz not null default now(),
        user_id     bigint references admin_users(id) on delete set null
      );
      create index peca_fotos_peca_id on peca_fotos(peca_id);
    `,
  },
];

export async function migrar(pool: Pool): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(727001)");
    await client.query(
      "create table if not exists schema_migrations (id text primary key, applied_at timestamptz not null default now())",
    );
    const { rows } = await client.query<{ id: string }>("select id from schema_migrations");
    const aplicadas = new Set(rows.map((r) => r.id));
    const novas: string[] = [];
    for (const m of MIGRACOES) {
      if (aplicadas.has(m.id)) continue;
      await client.query("begin");
      try {
        await client.query(m.sql);
        await client.query("insert into schema_migrations (id) values ($1)", [m.id]);
        await client.query("commit");
        novas.push(m.id);
      } catch (err) {
        await client.query("rollback");
        throw err;
      }
    }
    return novas;
  } finally {
    await client.query("select pg_advisory_unlock(727001)").catch(() => {});
    client.release();
  }
}
