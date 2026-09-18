Sim. Tudo isso você consegue no painel da Meta for Developers, com exceção do AUTH_SECRET e do APP_URL, que são gerados/configurados no seu próprio servidor.

Vou separar exatamente onde conseguir cada item.

1. WHATSAPP_APP_ID

Você cria um aplicativo na plataforma de desenvolvedores da Meta:

Meta for Developers

Depois:

Meus Apps → Criar aplicativo → Business

Dentro do aplicativo, o App ID aparece nas informações básicas do aplicativo.

Esse valor vai para:

WHATSAPP_APP_ID=123456789012345
2. WHATSAPP_APP_SECRET

No mesmo aplicativo:

Configurações → Básico

Você verá:

App ID
App Secret

O App Secret deve ficar somente no servidor.

WHATSAPP_APP_SECRET=xxxxxxxxxxxxxxxxxxxxxxxx

Nunca coloque isso no frontend, GitHub ou envie para seus clientes.

3. Produto WhatsApp

Dentro do seu App da Meta:

Adicionar produto → WhatsApp → Configurar

A partir daí seu aplicativo passa a ter acesso à configuração da WhatsApp Business Platform.

A documentação atual da Meta confirma que o Cloud API trabalha com Business Portfolio + WABA + número comercial.

4. Facebook Login

No seu App da Meta você precisa adicionar/configurar:

Facebook Login for Business

É isso que permitirá ao seu cliente clicar:

Conectar com Facebook

e autorizar seu sistema.

No seu caso, o fluxo será:

Seu SaaS
   ↓
"Conectar com Facebook"
   ↓
Meta
   ↓
Cliente faz login
   ↓
Cliente autoriza seu aplicativo
   ↓
Seu callback recebe a autorização
   ↓
Seu servidor descobre WABA + número
   ↓
WhatsApp conectado
5. Redirect URI

Essa parte você não "consegue" na Meta; você define de acordo com o endereço do seu sistema.

Por exemplo, se seu SaaS está em:

https://meusistema.com

então:

https://meusistema.com/api/whatsapp/oauth/callback

Você coloca esse endereço na configuração do Facebook Login for Business.

No .env:

APP_URL=https://meusistema.com

E seu código usa:

/api/whatsapp/oauth/callback

Portanto:

APP_URL
   +
/api/whatsapp/oauth/callback
   =
https://meusistema.com/api/whatsapp/oauth/callback
6. Permissões

Para o seu caso, você vai trabalhar principalmente com:

whatsapp_business_management
whatsapp_business_messaging

A permissão:

business_management

pode ser necessária dependendo de como você fará a descoberta/acesso aos ativos empresariais. A documentação atual da Meta destaca as duas permissões de WhatsApp como principais e indica que business_management depende do caso de uso.

Importante: se você pretende que clientes reais, que não são membros do seu App, conectem suas contas, não basta funcionar no modo Development. Você precisará configurar o aplicativo para produção e passar pelos requisitos de acesso/revisão aplicáveis ao seu caso. A documentação de webhooks também diferencia o cenário de desenvolvedor direto do de provedor/solution provider.

7. AUTH_SECRET

Esse não vem da Meta.

É um segredo do seu próprio sistema.

Você pode gerar no Linux:

openssl rand -hex 32

Vai sair algo parecido com:

8f4c...muitos caracteres...91ab

Então:

AUTH_SECRET=8f4c...91ab

No seu projeto ele será usado para coisas como:

criptografia AES-GCM
OAuth state
cookies protegidos
criptografia dos tokens do WhatsApp
8. Webhook HTTPS

Também é responsabilidade sua.

Por exemplo:

https://meusistema.com/api/webhooks/whatsapp/abc123

Seu servidor precisa estar acessível pela internet através de HTTPS.

Quando o WhatsApp envia uma mensagem:

Cliente
   ↓
WhatsApp
   ↓
Meta
   ↓
https://meusistema.com/api/webhooks/whatsapp/abc123
   ↓
Seu backend
   ↓
Banco
   ↓
BullMQ
   ↓
IA
   ↓
WhatsApp

A Meta utiliza o webhook para entregar eventos e mensagens ao seu servidor.

Então, no final, seu .env ficaria aproximadamente assim
# Seu sistema
APP_URL=https://meusistema.com

# Segurança
AUTH_SECRET=SEU_SEGREDO_GERADO

# Meta
WHATSAPP_APP_ID=SEU_APP_ID
WHATSAPP_APP_SECRET=SEU_APP_SECRET

E não:

WHATSAPP_ACCESS_TOKEN=...
WHATSAPP_VERIFY_TOKEN=...

como configuração global, porque pela arquitetura que você mostrou esses dados devem ser tratados por conexão/cliente, e não como uma credencial única do SaaS.

O mais importante

Você, como dono do SaaS, precisa fazer essa configuração uma vez:

                 VOCÊ
                  │
                  ├── Meta Developer Account
                  ├── Meta Business App
                  ├── WhatsApp Product
                  ├── Facebook Login for Business
                  ├── App ID
                  ├── App Secret
                  ├── Redirect URI
                  ├── Permissões
                  ├── APP_URL
                  ├── AUTH_SECRET
                  └── Webhook HTTPS
                           │
                           ▼
                    ┌─────────────┐
                    │   SEU SaaS  │
                    └─────────────┘
                           ▲
                           │
                 vários clientes
                           │
              ┌────────────┼────────────┐
              ▼            ▼            ▼
           Cliente A    Cliente B    Cliente C
           WhatsApp     WhatsApp     WhatsApp

Depois disso, seu cliente não deveria receber APP_SECRET, APP_ID, AUTH_SECRET nem token técnico. Ele simplesmente entra no seu painel e clica em "Conectar com Facebook".

A própria documentação da Meta confirma que a inscrição/integração do WABA envolve esses ativos e que a assinatura do WABA ao aplicativo é o que permite receber os eventos no webhook configurado.

Se você quiser, eu posso te passar 
o passo a passo exato dentro do painel da Meta, tela por tela, para criar esse App e deixar seu SaaS pronto para o primeiro cliente.