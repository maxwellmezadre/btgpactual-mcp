# Changelog

Todas as mudanças relevantes deste projeto ficam aqui. O formato segue o
[Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o projeto usa
[Versionamento Semântico](https://semver.org/lang/pt-BR/).

## [Unreleased]

### Fixed

- Fatura completa: o BTG passou a mandar o id da fatura como texto e a própria
  página dele parou de carregar ("A página da fatura completa não disse o mês").
- Fatura paga que só tinha sido lida antes do pagamento volta a ser lida, e
  ganha o valor pago.
- Fatura paga que saiu do gráfico não perde mais o portador (titular ou
  adicional) quando é relida ou no `sync --reparse`.
- `sync --reparse` mantém a data da captura: antes, dado velho aparecia como
  recém-lido em `asOf`. Também não traz de volta linhas de um extrato antigo.
- Bloqueio do firewall do BTG aciona a pausa de 30 minutos; antes parecia
  sessão expirada e pedia login.
- Sessão que vence no meio do `sync` para na hora com o motivo certo, em vez de
  três tentativas em cada tela.
- O perfil do navegador de leitura não guarda mais a sessão em claro no disco
  (`Session Storage`), nem cresce a cada leitura.
- Queda de rede numa chamada de investimentos é tentada de novo.
- Um navegador aberto antes de um novo `login` não grava mais a sessão antiga
  por cima da nova.
- `doctor` acusa sessão vencida e qualquer tela lida por um parser antigo;
  `auth_status` diz se o navegador está aberto agora.

- Extrato da conta investimento: as linhas saíam sem data e só dos últimos 30
  dias. Agora vêm com data e saldo, desde a abertura da conta.
- Um 403 isolado da API de investimentos não é mais tratado como sessão caída.
- O binário único só abria o navegador na máquina em que foi compilado: o
  Playwright procurava os arquivos dele no caminho de lá.

### Changed

- `investments_statement` filtra por período, texto e direção, e soma o que
  filtrou; `statement` deu lugar a `balance`, `coverage` e `totals`.
- `sync` mais rápido: o app do BTG fica no cache do Chrome entre as telas, mês
  pago já lido não é clicado de novo e as faturas abrem direto pelo id.
- Limite por tela de 20 para 40 s: desistir cedo saía mais caro que esperar.

### Removed

- `BTG_COMPACT`, que não tinha efeito.
- `period_days` / `--period-days`: o extrato vem sempre inteiro.

### Added

- Histórico completo dos investimentos: `investments_trades` (compras, vendas,
  aplicações e resgates, com preço e custos), `investments_performance`
  (evolução mês a mês, rentabilidade por classe contra os índices, histórico de
  um ativo) e `investments_earnings` (dividendos, cupons, amortizações).
- `investments_position` com `month`: a carteira no fim de um mês passado.
- `export` de `trades` e `investment_statement`.
- `watch`: renova a sessão pelo "Continuar conectado" do próprio app e sincroniza
  de tempos em tempos, até o banco encerrar a sessão, cerca de duas horas depois
  do login.
- `auth_status` mostra `expiresAt` e o que o `watch` está fazendo.
- `sync` com o `watch` rodando pede a leitura completa a ele e volta na hora
  (`mode: "queued"`), em vez de abrir um segundo navegador na mesma sessão.
- `deploy/vps`: instala o `watch` num servidor Linux, com o MCP num socket Unix.
  O arquivo `remote` faz o `btgpactual` do computador responder pelo servidor, e
  o `login` entrega a sessão a ele ([docs/VPS.md](docs/VPS.md)).
- `login` numa aba do Ardia quando ele é o navegador padrão do macOS.
  `BTG_LOGIN_BROWSER=chrome` mantém a janela do Chrome.
- Histórico de faturas: o `sync` ganhou a fase `history`, que lê a página
  "Fatura completa" de cada mês que o gráfico do app já não mostra (desde a
  primeira fatura do cartão) e, em todas as faturas, vencimento, fechamento,
  valor e valor pago. Meses pagos já lidos não são relidos.
- `invoice` mostra `dueDate`, `closingDate`, `total` e `paid` de qualquer mês
  lido, não só da fatura fechada.

- `login`: abre uma janela comum do Google Chrome no app do BTG, espera o
  login humano (senha, reCAPTCHA, verificação em duas etapas, escolha da
  conta), testa a sessão no navegador de leitura, grava cifrada e fecha a
  janela. `--attach` copia de um Chrome já aberto com porta de depuração.
- Sessão cifrada em repouso (AES-256-GCM) com `sessionStorage`,
  `localStorage`, cookies e user agent, restaurada no navegador de leitura
  antes de o app carregar.
- Navegador de leitura (Chrome headless) para os dois canais do app: JSON do
  canal de investimentos com os cabeçalhos de sessão do próprio app, e telas
  do banco (`/cartoes`, `/conta-corrente`) lidas já renderizadas.
- Parsers do canal de investimentos: hub da home (conta corrente, cartões,
  conta investimento, Open Finance), saldo detalhado, carteira por classe e
  produto, extrato da conta investimento e lançamentos futuros.
- Parsers das telas do banco: fatura fechada, meses e status, gasto por
  portador (titular e adicional), lançamentos com parcela e tipo; extrato da
  conta corrente com saldo do dia e agendamentos.
- Sync clica em cada mês do gráfico de faturas (paga, fechada, aberta e
  futuras) com mouse real e só aceita a lista quando o gráfico confirma o mês;
  pagina o extrato até o fim. Cliques nunca são repetidos.
- Sync em fases (investimentos, faturas, extrato) com cursor no cache: a tool
  para entre fases depois de `max_seconds` (padrão 50) e devolve `done:
  false`; o CLI repete até terminar; uma sessão expirada no meio retoma da
  mesma fase depois do `login`.
- Cache SQLite com valores em centavos e as respostas brutas, e `sync
  --reparse` para reprocessar sem rede.
- 15 tools, iguais no MCP e no CLI: `auth_status`, `login`, `doctor`, `sync`,
  `account_balance`, `account_statement`, `cards_list`, `invoice`,
  `invoice_transactions`, `investments_position`, `investments_statement`,
  `open_finance_summary`, `spending_summary`, `export`, `raw_get`.
- Fila serial com intervalo, novas tentativas só para falhas transitórias e
  pausa anti-bot de 30 minutos gravada no cache.
- `BTG_READ_ONLY=1`, que remove `login`, `sync` e `export` do servidor.
- Scripts `verify`, `gen-tools-doc`, `install` e `capture-fixtures`; CI e
  release com binários e publish no npm por OIDC.

### Fixed

- Compra internacional nos meses do gráfico de faturas entrava com o valor em
  dólar lido como real (Contabo "US$ 22,75" virava R$ 22,75 em vez de
  R$ 124,90), e somas de fatura e `spending_summary` saíam menores. A
  timeline só mostra a moeda original: `parseBrl` agora recusa outra moeda e
  o valor em reais vem da página "Fatura completa" do mês. Rode `btgpactual
  sync --reparse` para corrigir o cache sem rede.
- O navegador de leitura reaproveitava os cabeçalhos de uma sessão anterior
  depois de reiniciar: o warm-up "terminava" na hora e a primeira chamada
  dava 401 mesmo com uma sessão nova salva.
- Um navegador fechado por fora (crash, `kill`) era reutilizado e toda chamada
  falhava com "Target page, context or browser has been closed".
- Um 401 ou um redirecionamento ao login fecha o navegador de leitura, então a
  chamada seguinte relê a sessão do disco (pega um `login` feito em outro
  processo). `login` fecha o navegador de leitura antes de começar.
- Dois processos (o servidor MCP e o CLI, ou dois servidores) disputavam o
  perfil do Chrome; o segundo agora usa um perfil temporário.
- `bun run setup` troca o binário com rename atômico: sobrescrever no lugar
  matava os servidores MCP em execução no macOS.

[Unreleased]: https://github.com/maxwellmezadre/btgpactual-mcp/commits/main
