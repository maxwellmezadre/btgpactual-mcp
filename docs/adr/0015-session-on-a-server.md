# ADR-0015: A sessão mora numa máquina só

Status: Aceito

## Contexto

A sessão cai com 20 minutos sem renovar, então quem renova precisa ficar sempre
ligado. O login precisa de uma pessoa e de uma tela, que o servidor não tem. E
outros programas já chamam o `btgpactual` do computador.

## Decisão

O servidor guarda a sessão e o cache e é o único que fala com o banco. No
computador, o arquivo `remote` faz o mesmo binário repassar cada comando por
SSH. O `login` roda local, entrega a sessão ao servidor e apaga a cópia.
Serviços do próprio servidor usam o MCP por um socket Unix, aberto por grupo.

## Consequências

- Quem já chamava o binário não muda nada.
- Nenhuma porta é aberta: tudo passa por SSH ou pelo socket.
- Sem rede até o servidor, o computador não responde. Não há cópia do cache
  aqui, para nunca responder com dado velho sem avisar.
