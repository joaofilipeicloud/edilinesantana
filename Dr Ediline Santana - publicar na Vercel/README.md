# Site da Dra. Ediline Santana

Site responsivo com página estática e API Node.js serverless na Vercel. Agenda, reservas, contas administrativas, fotos da hero, galeria de procedimentos e ntfy usam o Supabase (Database e Storage). A chave secreta do Supabase permanece somente no servidor.

## Arquivos de publicação

Envie todos os arquivos desta pasta para o GitHub, incluindo `api/`, `scripts/`, `vercel.json`, `assets/ediline-santana.png` e `supabase/schema.sql`. Não publique nenhum segredo. O roteiro detalhado, em formato que abre no Bloco de Notas, está em [`PASSO A PASSO - PUBLICAR NA VERCEL.txt`](<PASSO A PASSO - PUBLICAR NA VERCEL.txt>).

## Primeiro acesso ao painel

Na primeira inicialização, se a tabela `admin_users` estiver vazia, a API cria a conta proprietária a partir das variáveis `ADMIN_USERNAME` e `ADMIN_PASSWORD`. Use o cadeado no topo para entrar. Depois, a conta proprietária pode criar e remover acessos em **Acessos ao painel**. Em **Fotos do site**, todos os administradores podem substituir a foto da hero e publicar/remover fotos da galeria. As imagens são otimizadas no navegador e enviadas ao bucket público `clinic-media` do Supabase Storage.

O agendamento pede unidade, tratamento, data, horário e contato. A unidade também é salva com a reserva e aparece no painel e na notificação ntfy. As opções públicas são Feira de Santana e Santo Estêvão.

## Segurança e inspeção

O painel usa cookie de sessão assinado `HttpOnly`, `SameSite=Strict` e `Secure` em produção, validação do usuário no Supabase, limite de tentativas de login por instância, validação de origem nas ações administrativas, CSP e cabeçalhos contra enquadramento e MIME incorreto. A chave Supabase privilegiada existe somente nas variáveis de ambiente do servidor. Configure-a como `SUPABASE_SECRET_KEY` (`sb_secret_...`); a chave legada continua compatível via `SUPABASE_SERVICE_ROLE_KEY`.

Um site público não consegue impedir que alguém veja seu HTML, CSS, imagens ou dados enviados ao navegador. Desativar seleção de texto ou o menu do botão direito não esconde o código e prejudica acessibilidade; a proteção real está no servidor e no banco.

## Indexação no Google

O site tem título, descrição, imagem social, `robots.txt` e sitemap XML. Após publicar, verifique a URL em Google Search Console, solicite indexação da página inicial e envie `/sitemap.xml`. O Google decide quando e como mostrar o resultado; os metadados não garantem posição nem prazo.

Cadastre `PUBLIC_SITE_URL` na Vercel com a URL HTTPS pública do site para preencher o endereço canônico, a imagem social e o sitemap corretamente. O guia completo está no [arquivo de publicação](<PASSO A PASSO - PUBLICAR NA VERCEL.txt>).
