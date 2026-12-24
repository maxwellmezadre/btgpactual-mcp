import { Type } from "@sinclair/typebox";
import { runSync } from "../cache/sync.js";
import { AuthError } from "../core/errors.js";
import { expiresAt } from "../session/snapshot.js";
import { requestFull, watchStatus } from "../session/watch-state.js";
import { defineTool } from "./define.js";

/** Keeps one MCP call well under common client timeouts; the model calls again while done=false. */
export const DEFAULT_MAX_SECONDS = 50;

export const sync = defineTool({
  name: "sync",
  description:
    "Baixa os dados do BTG para o cache local em 5 fases: investimentos (saldos, carteira, extrato da " +
    "conta investimento; segundos), histórico de investimentos (compras, vendas, proventos, evolução e a " +
    "carteira de cada mês), faturas do cartão (cada mês ainda aberto do gráfico), histórico de faturas " +
    "(vencimento, valor e valor pago, e as faturas antigas desde a primeira) e extrato da conta corrente " +
    "(todas as páginas). Os históricos levam alguns minutos na primeira vez; depois só o que é novo é lido. " +
    "Cada chamada para entre fases ao passar de `max_seconds` e " +
    "devolve done=false: chame de novo com os mesmos `parts` até done=true. Precisa de sessão ativa; se " +
    "falhar por sessão, peça `login` ao usuário. Com o `watch` rodando, só pede a ele uma leitura completa " +
    "e responde na hora com mode=queued: acompanhe em `watch` no `auth_status`. `reparse` reprocessa o que já está salvo, sem rede.",
  readOnly: false,
  input: Type.Object({
    parts: Type.Optional(
      Type.Union([Type.Literal("all"), Type.Literal("investments"), Type.Literal("banking")], {
        description: "all (padrão), investments (só JSON, sem telas) ou banking (telas de cartão e extrato)",
      }),
    ),
    reparse: Type.Optional(Type.Boolean({ description: "Reprocessa o cache com os parsers atuais, sem rede" })),
    max_seconds: Type.Optional(
      Type.Integer({
        minimum: 10,
        maximum: 900,
        description: "Para entre fases depois deste tempo e devolve done=false (default 50)",
      }),
    ),
  }),
  run: async (args, ctx) => {
    if (!args.reparse && watchStatus(ctx.cache())?.active) {
      const session = ctx.session.load();
      if (!session || ctx.now() >= expiresAt(session)) throw new AuthError("A sessão do BTG caiu.");
      requestFull(ctx.cache(), ctx.now());
      return { mode: "queued" as const, done: true, steps: [], stats: ctx.cache().stats() };
    }
    return runSync(ctx, {
      ...(args.parts ? { parts: args.parts } : {}),
      ...(args.reparse ? { reparse: true } : {}),
      budgetMs: (args.max_seconds ?? DEFAULT_MAX_SECONDS) * 1000,
    });
  },
});
