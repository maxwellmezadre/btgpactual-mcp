# Login

## Por que precisa de um navegador

O BTG não oferece API para pessoa física. O app web guarda a sessão no
`sessionStorage` do navegador, em chaves embaralhadas, e cifra as chamadas do
canal do banco. A única forma estável de obter uma sessão é a mesma de uma
pessoa: abrir o app, fazer login e passar pela verificação em duas etapas.

O login também precisa ser num navegador **comum**. O reCAPTCHA do BTG
reconhece um navegador controlado por automação (Playwright, Puppeteer) e não
deixa passar, por mais que você clique.

## O caminho normal

```sh
btgpactual login
```

1. A ferramenta abre o Google Chrome como um programa comum, com um perfil
   próprio (`login-chrome/`) e a porta de depuração local ligada.
2. Você faz o login, resolve o "não sou robô", aprova a verificação em duas
   etapas e clica em **Acessar** na conta.
3. A cada 2 segundos a ferramenta olha a aba pela porta de depuração. Enquanto
   a aba estiver na tela de login ou na seleção de conta, ela só espera.
4. Quando a aba chega à tela inicial, a ferramenta copia a sessão e testa: abre
   o navegador de leitura (headless) com a cópia e faz uma chamada ao BTG. Se a
   cópia parar na seleção de conta, continua esperando.
5. Com o teste aprovado, grava a sessão e fecha a janela.

A porta de depuração só fica aberta enquanto a janela existe. Ela é ligada sem
`--remote-allow-origins`: a ferramenta não precisa disso, e essa opção deixaria
qualquer página web aberta na máquina ler a sessão.

## No Ardia

Se o Ardia é o navegador padrão do macOS e o comando `ardia`
está instalado, o `login` usa uma aba dele em vez da janela do Chrome:

1. Abre o app do BTG numa aba nova do seu perfil principal, pelo comando `ardia`.
2. Acompanha só o endereço da aba, sem tocar na página, enquanto você entra e
   escolhe a conta.
3. Na tela inicial, copia a sessão da aba e testa, como no passo 4 acima.
4. Grava a sessão e fecha a aba que abriu.

Nenhuma porta de depuração é aberta. `--fresh` não tem efeito, porque não há perfil
próprio para apagar. `BTG_LOGIN_BROWSER=chrome` volta para a janela do Chrome. O
Chrome continua necessário: é ele, sem janela, que lê os dados do banco.

## Usando um Chrome que você já abriu

```sh
btgpactual login --attach
```

Copia a sessão de um Chrome que você abriu com `--remote-debugging-port=9222`
e onde já está logado. A janela não é fechada, porque não foi a ferramenta que
a abriu.

## O que é gravado, e onde

`~/.config/btgpactual-mcp/session.enc`, cifrado com AES-256-GCM, permissão
0600, contendo:

- o `sessionStorage` e o `localStorage` da origem `app.btgpactual.com`;
- os cookies que o app envia (inclusive os HttpOnly);
- o user agent do navegador do login, repetido pelo navegador de leitura;
- o número da conta de investimento, descoberto no teste.

Nenhuma senha é gravada, porque a ferramenta nunca a vê.

## Ciclo de vida

A sessão do banco expira uma hora depois do login, mesmo em uso (medido em outubro de 2026); usar não a renova. O cache não expira: as
perguntas continuam respondidas com os dados do último `sync`. Quando o `sync`
disser que a sessão caiu, rode `btgpactual login` de novo. Fechar a janela de
login não derruba a sessão copiada.

## Mantendo a sessão viva

O que renova a sessão é o aviso "Tempo limite de inatividade", que o app mostra
aos 55 minutos: o botão **Continuar conectado**. O login vale uma hora, mas cada
renovação só vale cerca de 20 minutos. `btgpactual watch` abre esse aviso e
aperta esse botão a cada 10 minutos, no navegador sem janela, e aproveita para
sincronizar.

**Isso não mantém a sessão para sempre.** Mesmo renovada, ela cai cerca de duas
horas depois do login (medido em dezembro de 2026; ver
[INTERNAL-API.md](INTERNAL-API.md#autenticação)). Daí em diante o cache responde
com os últimos dados, e só um login novo volta a atualizar.

- Se a renovação falhar, tenta de novo em 2 minutos. Depois de três recusas do
  banco (ou da primeira, se o prazo já passou), mostra uma notificação no macOS
  e espera o próximo `btgpactual login`.
- Com o computador dormindo nada roda: mais de 20 minutos dormindo derruba
  a sessão. Para não depender dele, use um servidor ([VPS.md](VPS.md)).
- Entrar no BTG em outro navegador pode derrubar a sessão copiada.
- Enquanto o `watch` roda, `session.enc` abre a sua conta o tempo todo, e não
  só por uma hora. Pare o `watch` e apague o arquivo para encerrar.

## Revogando

- Apague a sessão local: `rm ~/.config/btgpactual-mcp/session.enc`.
- Apague os perfis: `rm -rf ~/.config/btgpactual-mcp/login-chrome ~/.config/btgpactual-mcp/browser-profile`.
- Encerre as sessões no app do BTG (configurações de segurança) se suspeitar
  de qualquer cópia indevida.
