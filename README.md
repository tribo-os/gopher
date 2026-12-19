# Gopher Studio

O Leitor abre endereços Gopher e apresenta pastas, documentos, buscas e mídias
como itens clicáveis. A busca Veronica-2 abre no mesmo leitor, com histórico de
navegação. A lista inicial tem servidores públicos sugeridos, e o app importa
automaticamente o catálogo de servidores do Floodgap. O diretório guarda um
registro por host e porta, com o seletor anunciado. O cache guarda o
conteúdo por host, porta e seletor por 24 horas. Se o servidor estiver
indisponível, a leitura pode aproveitar uma cópia anterior. Limpar o cache
preserva o diretório, os favoritos e a publicação.

Na aba **Servidor**, escreva uma página ou use **Adicionar mídia**, salve e
inicie o serviço. A porta inicial é 7070 e o acesso inicial é pelo próprio
computador. Para publicar na LAN, marque a opção e informe o IPv4 privado do
computador ou seu nome .local. O painel mostra os endereços deste computador e
da rede. Leia o conteúdo salvo em **Leitor → Início → Minha publicação** ou pelo
botão **Abrir no Leitor** na aba **Servidor**. Essa prévia também abre quando o
serviço TCP está parado. O servidor funciona enquanto o processo do
aplicativo está ativo. A configuração, as páginas e as mídias ficam no
armazenamento local e podem ser usadas quando o serviço for iniciado de novo.

O editor aceita Markdown e gera a referência da imagem ou do vídeo ao anexar
um arquivo. O limite por mídia é de 24 MiB e o limite por imagem exibida é de
4 MiB. Os formatos habilitados para envio são PNG, JPEG, GIF, WebP, AVIF, MP4,
WebM e Ogg Theora.

## Executar fora do Tribo OS

Com Python 3.12 ou superior, instale as dependências de requirements.txt e o
Uvicorn. Execute python main.py e abra http://127.0.0.1:8000. A execução
independente usa o conteúdo de gopher_root e guarda o cache em .gopher-data.
O pacote da Loja usa o serviço de aplicativos do Tribo OS e o Monaco
compartilhado, quando disponível.
