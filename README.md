# Gopher Studio

O Leitor abre endereços Gopher e apresenta pastas, documentos, buscas e mídias
como itens clicáveis. A busca Veronica-2 abre no mesmo leitor, com histórico de
navegação. A lista inicial tem servidores públicos sugeridos, e o app importa
automaticamente o catálogo de servidores do Floodgap. O diretório guarda um
registro por host e porta, com o seletor anunciado. O cache guarda o
conteúdo por host, porta e seletor por 24 horas. Se o servidor estiver
indisponível, a leitura pode aproveitar uma cópia anterior. Limpar o cache
preserva o diretório, os favoritos e a publicação.

Na aba **Servidor**, crie uma categoria e, se precisar, subpastas. Salve as páginas
Markdown dentro delas. Cada pasta pode ter sua própria pasta **midia**. Use
**Adicionar mídia** no editor para enviar um arquivo e inserir a referência
relativa. As páginas e URLs existentes continuam disponíveis.

**Iniciar servidor** usa a porta 7070 por padrão e permite acesso pela rede.
Desmarque a opção de rede para escutar apenas no próprio computador. O painel
mostra os endereços locais em IPv4 e IPv6 quando disponíveis. **Verificar acesso
externo** usa o ipify para descobrir o IPv4 público e o MtrXTools para consultar
somente a porta deste servidor. O resultado indica alcance TCP. No IPv4,
redirecionamento de porta e NAT podem afetar o resultado. No IPv6, é necessário
um endereço global e o firewall deve permitir a entrada.

Leia o conteúdo salvo em **Leitor → Início → Minha publicação** ou pelo
botão **Abrir no Leitor** na aba **Servidor**. Essa prévia também abre quando o
serviço TCP está parado. O servidor funciona enquanto o processo do
aplicativo está ativo. A configuração, as páginas e as mídias ficam no
armazenamento local e podem ser usadas quando o serviço for iniciado de novo.

Imagens remotas usam a URL original ou o servidor da própria página Gopher
quando a referência é relativa. O limite por mídia é de 24 MiB e o limite por imagem exibida é de
4 MiB. Os formatos habilitados para envio são PNG, JPEG, GIF, WebP, AVIF, MP4,
WebM e Ogg Theora.

## Executar fora do Tribo OS

Com Python 3.12 ou superior, instale as dependências de requirements.txt e o
Uvicorn. Execute python main.py e abra http://127.0.0.1:8000. A execução
independente usa o conteúdo de gopher_root e guarda o cache em .gopher-data.
O pacote da Loja usa o serviço de aplicativos do Tribo OS e o Monaco
compartilhado, quando disponível.
