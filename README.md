# Diário de Bordo

Controle de quem está com o carro da empresa: quem levou, para onde foi, quando saiu,
quando volta, quilometragem, combustível, ocorrências e reservas.

- **Frontend**: HTML, CSS e JavaScript puros (sem build), publicado no **GitHub Pages**.
- **Backend**: **Rust** (Axum + SQLite) para a equipe toda compartilhar os mesmos dados.

> O GitHub Pages só hospeda arquivos estáticos, então o servidor Rust precisa rodar em outro
> lugar (Render, Railway, Fly.io, uma VPS, um computador da empresa…). Sem servidor, o site
> funciona em **modo local**, salvando os dados só no navegador. Serve para testar ou para um
> único computador.

## Funcionalidades

| Seção | O que faz |
|---|---|
| **Pátio** | Quadro de chaves: carros disponíveis ficam no gancho; os que saíram viram um bilhete com quem levou, destino, horário de saída, retorno previsto e tempo restante. Atrasos ganham carimbo vermelho. |
| **Reservas** | Reserva o carro para um horário futuro. O carro fica bloqueado nesse período, e o sistema recusa reservas e saídas que conflitem. Na hora, é só "Retirar". Reservas não retiradas ficam destacadas. |
| **Quadro do dia** | Linha do tempo com uma faixa por veículo: reservas, saídas em rota, atrasos e devoluções. Clique num espaço vazio para reservar aquele horário. |
| **Livro de registros** | Histórico com filtros (busca, veículo, pessoa, situação, período), km rodados, % de devoluções no horário e exportação para CSV (abre no Excel). |
| **Cadastros** | Veículos (placa antiga ou Mercosul, modelo, cor, hodômetro) e pessoas (setor, telefone, CNH). Quem ainda não tem cadastro é incluído automaticamente na primeira saída. |

Em cada saída o sistema registra: veículo, quem levou, destino, finalidade, passageiros, saída
prevista e real, retorno previsto e real, km de saída e de chegada, combustível na saída e na
chegada, observações e ocorrências (avarias, multas, abastecimento). O hodômetro do veículo é
atualizado no retorno.

## Rodar localmente

Precisa do [Rust](https://rustup.rs).

```bash
cd backend
cargo run
```

Abra http://localhost:8080. O backend também serve a pasta `frontend/`.

Testes: `cargo test`.

### Variáveis de ambiente

| Variável | Padrão | Para quê |
|---|---|---|
| `PORT` | `8080` | Porta HTTP |
| `DATABASE_PATH` | `diario.db` | Arquivo SQLite |
| `ACCESS_KEY` | vazio | Se definida, a API exige o cabeçalho `X-Access-Key`. No site, informe a chave no botão de conexão (canto superior direito). |
| `ALLOWED_ORIGINS` | qualquer | Origens liberadas no CORS, ex.: `https://seu-usuario.github.io` |
| `STATIC_DIR` | `../frontend` se existir | Pasta do frontend servida pelo backend. Vazio = só API. |

## Publicar

### 1. Backend no Render (um clique)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/edpl22/diario-de-bordo)

O `render.yaml` cria o serviço com Docker, disco de 1 GB em `/data` para o SQLite e uma `ACCESS_KEY` gerada.
Usa o plano **Starter** (o mais barato com disco). No plano gratuito o disco não existe e o banco é
apagado a cada reinício. Depois do deploy, copie a URL do serviço (ex.: `https://diario-de-bordo.onrender.com`)
e o valor de `ACCESS_KEY` (aba *Environment*).

O `Dockerfile` funciona igual em Railway, Fly.io ou qualquer servidor com Docker:

```bash
docker build -t diario-de-bordo backend
docker run -p 8080:8080 -v diario-data:/data -e ACCESS_KEY=troque-isto diario-de-bordo
```

### 2. Frontend (GitHub Pages)

O site fica em **https://edpl22.github.io/diario-de-bordo**. O GitHub Pages publica a branch `gh-pages`,
que o workflow `site.yml` atualiza sozinho com a pasta `frontend/` a cada push na `main`.

Para apontar o site para o servidor Rust, crie a variável `API_URL` em
**Settings → Secrets and variables → Actions → Variables** com o endereço do backend
(ex.: `https://diario-de-bordo.onrender.com`) e rode o workflow de novo (aba Actions → *Atualizar site* → *Run workflow*).
Outra opção é editar `frontend/config.js`. Cada pessoa também pode trocar o servidor pelo botão de conexão no site;
a configuração fica salva no navegador.

Sem servidor, o site funciona em **modo local**: cada navegador guarda os próprios registros.

### Alternativa: Vercel

Em [vercel.com/new](https://vercel.com/new), importe o repositório e clique em **Deploy**: o `vercel.json`
já aponta para a pasta `frontend/`, sem build.

## API

Todas as datas usam ISO 8601 / RFC 3339 e são gravadas em UTC.

| Método | Rota | Descrição |
|---|---|---|
| GET | `/api/health` | Status (sem chave) |
| GET | `/api/overview` | Cada veículo ativo com a saída atual e a próxima reserva |
| GET/POST | `/api/vehicles` | Listar (`?all=1` inclui inativos) / cadastrar |
| PUT/DELETE | `/api/vehicles/{id}` | Editar / remover (com histórico: apenas desativa) |
| GET/POST | `/api/drivers` | Listar / cadastrar pessoas |
| PUT/DELETE | `/api/drivers/{id}` | Editar / remover |
| GET | `/api/trips` | Filtros: `vehicle_id`, `driver_id`, `status` (lista), `from`, `to`, `q`, `limit` |
| POST | `/api/trips` | Reserva; com `"start_now": true`, saída imediata |
| GET/PUT/DELETE | `/api/trips/{id}` | Ver / editar (reserva ou em rota) / excluir |
| POST | `/api/trips/{id}/start` | Retirar a reserva (`odometer_start`, `fuel_start`, `at`) |
| POST | `/api/trips/{id}/finish` | Registrar retorno (`odometer_end`, `fuel_end`, `return_notes`, `at`) |
| POST | `/api/trips/{id}/cancel` | Cancelar reserva |

Situações: `scheduled` (reservado), `in_progress` (em rota), `completed` (devolvido), `cancelled`.
Conflitos de horário retornam **409** com os detalhes da reserva que bloqueia.
Combustível vai de `0` (vazio) a `4` (cheio).

## Estrutura

```
backend/            API Rust
  src/main.rs       rotas, CORS, chave de acesso
  src/trips.rs      regras de saída, reserva, retorno e conflitos
  src/fleet.rs      veículos e pessoas
  src/models.rs     tipos
  src/db.rs         SQLite e migração
frontend/           site estático (GitHub Pages)
  index.html
  config.js         URL do servidor
  css/style.css
  js/app.js         telas e fichas
  js/api.js         cliente HTTP / escolha do modo
  js/local.js       modo local (mesmas regras, em localStorage)
  js/util.js        datas, placa Mercosul, formatação
```
