<p align="center"><img src="easyread/web/paperread-mark.png" width="88" alt="PaperRead"></p>

# PaperRead

Um espaço de pesquisa pessoal para descobrir, ler e conectar artigos científicos.

[Baixar PaperRead (v1.5.6)](https://github.com/YuriyLin/PaperRead/releases/latest) · [繁體中文](README.md) · [English](README.en.md) · [Relatar um problema](https://github.com/YuriyLin/PaperRead/issues)

![Release](https://img.shields.io/badge/release-v1.5.6-blue) ![Platforms](https://img.shields.io/badge/Windows_x64%20%7C%20macOS_arm64%20%7C%20Linux_x64-supported-2f6070) ![MIT](https://img.shields.io/badge/license-MIT-lightgrey)

> Confira o [Registro de alterações](CHANGELOG.md) para ver as novidades mais recentes.

Construído sobre o EasyRead, o PaperRead reúne descoberta bibliográfica, leitura bilíngue, conferência com o original e anotações em um único espaço local. A interface e o fluxo de pesquisa contam com suporte completo a **Português (Brasil)**, incluindo tradução de artigos, mapas mentais, análise profunda, exportação para o Obsidian e citações no padrão **ABNT (NBR 6023)**.

![Leitor bilíngue e página original do PDF](docs/images/en/readingpage.png)

## Por que o PaperRead?

Resultados de busca, progresso de leitura e anotações de pesquisa costumam ficar espalhados em ferramentas diferentes. O PaperRead ajuda você a escolher o que ler, manter vínculo direto com o artigo original e levar seu trabalho para sua própria base de conhecimento.

## Quatro módulos de pesquisa

### 01 · Descobrir e Organizar

Encontre artigos, monte listas de candidatos, organize a leitura em quadro Kanban e explore conexões.

![Quadro de leitura](docs/images/en/kanban.png)

![Trilha de leitura](docs/images/en/route.png)

| Recurso | Finalidade |
| --- | --- |
| Explorador de pesquisa | Buscar temas, conferências, periódicos e artigos relacionados |
| Candidatos e quadro de leitura | Organizar artigos, status e progresso |
| Trilhas de leitura | Planejar ordem de leitura e relações de citação |

### 02 · Ler e Anotar

Leia traduções lado a lado com o PDF original e registre suas ideias.

![Anotações manuscritas no leitor](docs/images/en/handwrite%26sticker.png)

| Recurso | Finalidade |
| --- | --- |
| Abas e visualização dividida | Alternar entre artigos ou compará-los lado a lado |
| Leitura bilíngue e página original | Conferir texto, equações, figuras e páginas do PDF |
| Escrita à mão, adesivos e caixas de texto | Anotar, selecionar por laço e agrupar objetos |
| Notas do artigo | Escrever em texto rico ou Markdown com mapa mental ao vivo |

### 03 · Analisar e Conectar

Saia de artigos isolados para comparações fundamentadas, mantendo a fonte sempre à mão.

![Mapa mental do artigo](docs/images/en/mindmap.png)

| Recurso | Finalidade |
| --- | --- |
| Busca entre artigos | Pesquisar nos originais e traduções e ir direto ao trecho |
| Análise profunda e comparação | Auditar métodos, evidências, ablações e limitações |
| Mapas mentais e chat com IA | Explorar a estrutura do artigo e fazer perguntas com citações |

### 04 · Construir sua Base de Conhecimento

Mantenha seu trabalho em arquivos abertos e reutilizáveis.

| Recurso | Finalidade |
| --- | --- |
| Exportação para Obsidian | Exportar notas, anotações e relatórios com WikiLinks em pastas localizadas |
| Citações acadêmicas | Gerar referências em **ABNT (NBR 6023)**, APA, GB/T 7714, BibTeX e Zotero RDF |
| Markdown e JSON | Organizar, fazer backup e versionar seus dados de pesquisa |

## Suporte a modelos de IA

| Tipo | Opções suportadas |
| --- | --- |
| CLI local | Antigravity CLI, Claude Code, Codex CLI |
| APIs na nuvem | OpenAI, Claude, Gemini, DeepSeek e outras |
| Modelos locais | Ollama, LM Studio |

O uso de IA é opcional. Gerenciamento da biblioteca, leitura de PDF, anotações manuscritas e organização de conhecimento funcionam sem modelo configurado. Tradução, chat com IA e análises exigem um modelo ativo.

## Instalação

Baixe em [Releases](https://github.com/YuriyLin/PaperRead/releases/latest):

- **Windows x64:** execute o instalador Setup (com suporte a Português do Brasil).
- **macOS Apple Silicon:** abra o DMG arm64 e arraste o aplicativo para Aplicativos.
- **Linux x64:** baixe o AppImage e execute `chmod +x PaperRead-*.AppImage` antes de abrir.

Edição via Docker no navegador:

```bash
git clone https://github.com/YuriyLin/PaperRead.git
cd PaperRead
docker compose up -d
```

Acesse `http://localhost:8765`. Para selecionar Português (Brasil) manualmente via variável de ambiente, use `EASYREAD_LANG=pt-BR` ou altere em **Configurações → Leitura → Idioma**. Consulte o [guia de contribuição](CONTRIBUTING.md) para desenvolvimento e execução a partir do código-fonte.

## Dados e privacidade

A biblioteca é armazenada localmente por padrão: `C:\Users\<usuario>\PaperRead` no Windows e `~/PaperRead` no macOS/Linux. Artigos e anotações são salvos em JSON e outros arquivos comuns que podem ser copiados ou versionados com Git. Modelos na nuvem e buscas bibliográficas enviam apenas o conteúdo relevante aos serviços selecionados.

## Documentação e contribuição

- [Guia do usuário](docs/pt-BR/index.html) · [Design do sistema](docs/design.md) · [Formato de dados](docs/data-format.md) · [API](docs/api.md) · [Changelog](CHANGELOG.md)
- [Como contribuir](CONTRIBUTING.md) · [Relatar problemas e sugestões](https://github.com/YuriyLin/PaperRead/issues)

Contribuições, relatos de bugs e feedback sobre fluxos de pesquisa são muito bem-vindos.

## Licença e créditos

O código é licenciado sob a [Licença MIT](LICENSE) e construído sobre o [EasyRead](https://github.com/Edwardxlai/easyread). Os recursos de adesivos possuem licenças próprias: Lucide (ISC), parte dos ícones Feather (MIT) e Mega Doodles Pack (CC BY-SA 4.0). Veja a [visão geral dos adesivos](data/stickers/README.md) e o [manifesto de licenças](data/stickers/license-manifest.json).
