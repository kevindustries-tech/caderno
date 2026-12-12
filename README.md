# Caderno

Página para o celular que lê e grava notas Markdown direto num repositório do GitHub.
Sem servidor e sem bibliotecas de terceiros. A chave de acesso é digitada pela pessoa e fica só no aparelho.

- Entradas de diário entram em `## AAAA-MM-DD`; sem internet, ficam numa fila e são enviadas depois.
- Edição: grava mandando o `sha` lido; se a nota mudou, mostra as duas versões.
- Não há botão de apagar nota.

Testes: `node testes.js`
