# Epson Reset em PHP

## Publicar o painel online

1. Extraia o conteúdo de **dist/Painel-Epson-PHP.zip** na pasta pública do seu site com PHP 8.2 ou mais recente. Pode ser a raiz do domínio ou uma subpasta. Abra a URL HTTPS e, se necessário, acrescente **/index.php**.
2. No painel, clique em **Baixar conector** e extraia **Conector-Epson-Windows.zip** no computador da impressora. Esse pacote inclui o PHP portátil x64 com FFI. No Windows, o PHP precisa do Microsoft Visual C++ Redistributable x64.
3. Abra **Iniciar-Conector.cmd**, cole a URL HTTPS final do painel, incluindo a subpasta se houver, e mantenha a janela aberta. O conector abre a página pareada no navegador padrão. Use Chrome ou Edge atualizado.
4. No painel aberto pelo conector, clique em **Buscar USB** e permita o acesso local caso o navegador solicite. Se a permissão estiver bloqueada, ajuste-a nas configurações do site e tente novamente.

O conector PHP atende apenas em **127.0.0.1:8766** e aceita somente a origem informada ao iniciar, com um token novo por execução. O navegador conversa diretamente com o conector. O PHP acessa o driver USBPRINT pelas DLLs do Windows e faz o backup no próprio PC. Use um domínio sob seu controle, com HTTPS e sem redirecionamento para outro domínio após o pareamento.

Para atualizar os pacotes depois de alterar o código, execute **php empacotar.php pasta-do-php-windows** na pasta do projeto e publique o novo ZIP. Para testar a hospedagem localmente, extraia o ZIP em uma pasta e execute **php -S 127.0.0.1:8780 -t pasta-extraida**. Informe **http://127.0.0.1:8780/** no conector durante esse teste.

## Usar sem hospedagem

Abra **Iniciar.cmd**. O navegador abre em **http://127.0.0.1:8766** e o conector PHP se comunica com o driver USBPRINT. O painel opera no próprio computador.

## Ler e resetar

1. Ligue a impressora, conecte o cabo USB e confira se o driver de impressão está instalado.
2. Abra o painel pelo iniciador do modo escolhido. Mantenha a janela aberta durante a manutenção.
3. Clique em **Buscar USB**, selecione o dispositivo e clique em **Ler contadores**. Confira o modelo identificado.
4. Após a manutenção física das almofadas, clique em **Resetar almofadas**, confirme a intervenção e aguarde a verificação da EEPROM.
5. Se houve gravação, desligue e ligue a impressora pelo botão de energia. Clique em **Buscar USB** e **Ler contadores** para conferir após ligar.

O programa salva os bytes afetados antes da gravação em **%LOCALAPPDATA%\EpsonResetLocal\backups**. Se uma gravação falhar, tenta restaurar os bytes alterados enquanto a mesma sessão USB estiver disponível. A mensagem do painel informa quando o estado ficou incerto e indica o arquivo de backup.

## Contadores e compatibilidade

- O reset segue **Waste ink pad counter** dos guias L395 e L800 da pasta de referência. Quando o perfil fornece dados de páginas, o painel mostra a leitura para consulta. Nos modelos com múltiplos registros, o painel exibe os valores individuais.
- O painel lista **51 modelos com perfis de manutenção**, incluindo L120, L210, L310, L360, L395, L3110, L3150, L3250, L4160, L800 e L805. A identificação depende do modelo informado pela própria impressora e da resposta do driver e do firmware. Se o canal de serviço recusar a operação, o painel exibe o erro.
- Uma fila instalada pode continuar no Windows mesmo quando a impressora está desligada ou desconectada. A busca usa a interface física USBPRINT.
- Se a impressora aparecer, mas falhar na leitura, aguarde os trabalhos na fila, feche o Epson Status Monitor e os demais programas de manutenção e tente novamente.

## Fontes e licença

O perfil reduzido em **models.json** foi extraído de [Epson God Mode, revisão 0f62c4d](https://github.com/iamandiradu/epson-god-mode/tree/0f62c4d718d7ee21988c97b8f2b80796857090fc), de Radu Iamandi e colaboradores. O projeto documenta [as fontes e licenças da tabela](https://github.com/iamandiradu/epson-god-mode/blob/0f62c4d718d7ee21988c97b8f2b80796857090fc/tools/upstream/README.md). A sessão D4 em PHP usa como referência [epson-usb 0.1.2](https://pypi.org/project/epson-usb/0.1.2/). A licença MIT da referência está em **LICENSE-epson-usb**. O código deste painel e o perfil são fornecidos sob AGPL-3.0-or-later. Veja **LICENSE**.

Para detalhes sobre a L3150, consulte [a indicação de fim de vida das almofadas](https://epson.com.br/faq/SPT_C11CG86301~faq-0000800-l3150) e [a consulta do contador de folhas](https://epson.com.br/faq/SPT_C11CG86301~faq-0000a7c-l3150?faq_cat=faq-8796127471692) no suporte Epson.
