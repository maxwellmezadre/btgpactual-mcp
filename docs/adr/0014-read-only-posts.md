# ADR-0014: Relatórios que o banco só entrega por POST

Status: Aceito

## Contexto

Três relatórios de investimentos (pedidos, proventos e histórico diário de um
ativo) recebem o filtro no corpo de um POST. Não há versão em GET. No mesmo
endereço moram chamadas que escrevem: cancelar um pedido, mudar o preço médio.

## Decisão

O navegador de leitura ganha `apiPost`, que só aceita os três caminhos de
`isReadPost` (`src/btg/paths.ts`), comparados por inteiro. Qualquer outro é
recusado antes de o navegador abrir. `raw_get` continua só com GET.

## Consequências

A regra do [ADR-0012](0012-strictly-read-only.md) continua: nada escreve na
conta. Um relatório novo por POST exige mudar a lista, com um teste.
