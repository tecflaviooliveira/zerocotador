# Epson Reset em PHP

## Publicar o painel WebUSB na Hostinger

1. Extraia todos os arquivos de **dist/Painel-Epson-PHP.zip** em **public_html** ou em uma subpasta de um site com PHP 8.2 ou mais recente.
2. Abra a URL **HTTPS** em uma janela atualizada do Chrome ou Edge. Se necessário, acrescente **/index.php**.
3. Ligue a Epson, conecte-a pelo cabo, clique em **Selecionar impressora** e escolha uma das impressoras disponíveis na janela do navegador.

O navegador no PC da impressora executa a comunicação WebUSB. O PHP da hospedagem fornece o painel e o catálogo de modelos. As leituras da EEPROM e o reset são locais ao navegador. O modo WebUSB faz a leitura antes e depois da gravação e dispensa arquivo de backup.

No Windows, a interface usada para a manutenção precisa estar acessível via WinUSB. A instalação do driver USBPRINT, mesmo com uma fila funcionando, não garante acesso ao WebUSB. Trocar o driver da mesma interface pode afetar a impressão. Consulte [os requisitos do WebUSB no Windows](https://developer.chrome.com/docs/capabilities/build-for-webusb).

Se o Chrome listar a impressora, mas não conseguir acessar as interfaces WebUSB, use o conector local com o painel online: feche os programas Epson e trabalhos de impressão, execute **Iniciar-Conector.cmd**, informe a URL HTTPS completa do painel (por exemplo, `https://seu-site/web/`) e mantenha a janela aberta. O conector abrirá o painel com uma autorização temporária e fará a comunicação pelo driver USBPRINT do Windows, sem trocar o driver da impressora.

Para atualizar o ZIP após alterar o projeto, execute **php empacotar.php**. Para conferir a página localmente, extraia o ZIP e execute **php -S 127.0.0.1:8780 -t pasta-extraida**. Abra **http://127.0.0.1:8780/** no navegador.

## Aplicativo local anterior

O iniciador **Iniciar.cmd** oferece o modo local do projeto em **http://127.0.0.1:8766**, usando o driver USBPRINT. Esse modo gera um backup dos bytes afetados em **%LOCALAPPDATA%\EpsonResetLocal\backups**. O pacote hospedado usa exclusivamente WebUSB.

## Ler e resetar

1. Ligue a impressora, conecte o cabo USB e confira se o driver de impressão está instalado.
2. Abra o painel e mantenha a aba aberta durante a manutenção.
3. Clique em **Selecionar impressora**, selecione o dispositivo e clique em **Ler contadores**. Confira o modelo identificado.
4. Após a manutenção física das almofadas, clique em **Resetar almofadas**, confirme a intervenção e aguarde a verificação da EEPROM.
5. Se houve gravação, desligue e ligue a impressora pelo botão de energia. Conecte-a no painel e leia os contadores para conferir após ligar.

Se a gravação falhar, o painel tenta recuperar os valores anteriores enquanto a sessão USB estiver disponível. A mensagem informa quando o estado ficou incerto.

## Identificação USB

Selecione uma impressora para iniciar a leitura automática. Clique em **Ler contadores** para consultar novamente e identificar a impressora pelo mesmo canal USB da L365. O navegador e o conector Windows consultam o modelo informado pela impressora. Cada família mantém seu próprio perfil de manutenção.

Os modelos L200, L8050, L18050 e M2140 permitem somente identificação USB. O painel mostra o modelo e encerra a sessão sem acessar a EEPROM. A leitura de contadores e o reset dependem de um perfil específico.

## Contadores e compatibilidade

- O reset segue **Waste ink pad counter** dos guias L395 e L800 da pasta de referência. Quando o perfil fornece dados de páginas, o painel mostra a leitura para consulta. Nos modelos com múltiplos registros, o painel exibe os valores individuais.
- O painel lista **63 modelos com perfis de manutenção**, incluindo L120, L210, L310, L360, L395, L3110, L3150, L3250, L4160, L800 e L805. A identificação depende do modelo informado pela própria impressora e da resposta do driver e do firmware. Se o canal de serviço recusar a operação, o painel exibe o erro.
- Uma fila instalada pode continuar no Windows mesmo quando a impressora está desligada ou desconectada.
- Se a impressora aparecer, mas falhar na leitura, aguarde os trabalhos na fila, feche o Epson Status Monitor e os demais programas de manutenção e tente novamente.

## Fontes e licença

O perfil reduzido em **models.json** foi extraído de [Epson God Mode, revisão 0f62c4d](https://github.com/iamandiradu/epson-god-mode/tree/0f62c4d718d7ee21988c97b8f2b80796857090fc), de Radu Iamandi e colaboradores. O projeto documenta [as fontes e licenças da tabela](https://github.com/iamandiradu/epson-god-mode/blob/0f62c4d718d7ee21988c97b8f2b80796857090fc/tools/upstream/README.md). A sessão D4 em PHP usa como referência [epson-usb 0.1.2](https://pypi.org/project/epson-usb/0.1.2/). A licença MIT da referência está em **LICENSE-epson-usb**. O código deste painel e o perfil são fornecidos sob AGPL-3.0-or-later. Veja **LICENSE**.

Para detalhes sobre a L3150, consulte [a indicação de fim de vida das almofadas](https://epson.com.br/faq/SPT_C11CG86301~faq-0000800-l3150) e [a consulta do contador de folhas](https://epson.com.br/faq/SPT_C11CG86301~faq-0000a7c-l3150?faq_cat=faq-8796127471692) no suporte Epson.

## Conector portátil para Windows x64

Se a leitura WebUSB falhar no Windows, abra ConectorUSB.exe pelo link do painel. Permita o acesso local no painel aberto pelo aplicativo. Para reabrir o painel, clique duas vezes no ícone da bandeja. Para finalizar, escolha Encerrar no menu desse ícone. O aplicativo não instala serviços nem altera drivers.

Para recompilar, use windows/Portatil.ps1 com o runtime PHP x64 do projeto na pasta runtime e a porta 8766 livre. O script testa a sessão local sem acessar a impressora. O endereço autorizado está fixado em windows/Conector.cs. Recompile se mudar o domínio ou caminho do painel.
