# Rodando num servidor

O `watch` precisa de uma máquina sempre ligada. Num servidor Linux ele renova a
sessão a cada 10 minutos e faz o sync completo a cada 2 horas, até o banco
encerrá-la, cerca de duas horas depois do login. O login continua
no seu computador, porque precisa de tela.

## Instalar ou atualizar

No seu computador, com acesso SSH de root a um Debian ou Ubuntu x64:

```sh
deploy/vps/install meu-servidor                # atualizar é rodar de novo
deploy/vps/install meu-servidor meu-grupo      # e deixa esse grupo usar o MCP
echo meu-servidor > ~/.config/btgpactual-mcp/remote
btgpactual login
```

O instalador compila o binário, instala o Google Chrome (o banco recusa
qualquer coisa que não seja um navegador de verdade), cria o usuário
`btgpactual` e liga os serviços. No servidor fica tudo em `/srv/btgpactual`.

## O que muda no seu computador

Com o arquivo `remote`, todo comando roda no servidor, por SSH, inclusive o
`btgpactual mcp` que o Claude usa. As exceções:

- `login` abre a janela aqui, manda a sessão para o servidor e apaga a cópia
  daqui. O serviço percebe a sessão nova e continua sozinho.
- `watch` é recusado: só uma máquina deve falar com o banco.
- `export` grava o arquivo no servidor.

Para voltar a usar tudo local, apague o arquivo `remote` e faça login.

## Outro serviço do mesmo servidor

O MCP também atende em `/run/btgpactual/mcp.sock`, no mesmo formato do stdio: um
JSON por linha, começando por `initialize`. Cada conexão é um processo próprio,
de até 15 minutos. Quem conecta precisa estar no grupo dado ao instalador, e não
alcança nem a sessão nem o banco SQLite.

Para uma tela de situação e um botão de atualizar:

- `auth_status` traz `expiresAt` e `watch`: se o serviço está ativo, o que lê
  agora (`syncing`), a última leitura completa, a próxima rodada e o que falhou.
- `sync` responde na hora com `mode: "queued"` e entrega o pedido ao `watch`,
  que lê tudo em até 10 segundos se estiver parado. Terminou quando `requested`
  é falso, `syncing` é nulo e `lastFullAt` passou da hora do pedido.

## Conferir

```sh
btgpactual status                                       # sessão e até quando vale
ssh meu-servidor journalctl -u btgpactual-watch -n 20   # uma linha por rodada
```

No servidor não há notificação: quando a sessão cai, `status` mostra o
`expiresAt` no passado, e o log pede o login.

## Segurança

Enquanto o serviço roda, quem é root no servidor consegue abrir a sua conta para
leitura. Para encerrar: `systemctl disable --now btgpactual-watch` e
`rm /srv/btgpactual/data/session.enc`.
