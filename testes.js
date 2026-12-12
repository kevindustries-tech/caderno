// node testes.js
const assert = require('assert');
const T = require('./texto.js');

const com = '---\ntipo: diario\n---\n\n## 2026-12-11\nontem\n\n## 2026-12-12\ntexto de hoje\n\n## 2026-12-13\namanhã\n';

let r = T.anexarEntrada(com, '2026-12-12', 'Título', 'corpo novo');
assert.strictEqual(r.texto, com.replace('texto de hoje\n', 'texto de hoje\n\n### Título\ncorpo novo\n'));
assert.strictEqual(T.anexarEntrada(r.texto, '2026-12-12', 'Título', 'corpo novo').jaEstava, true);

r = T.anexarEntrada(com, '2026-12-14', '', 'outro');
assert.strictEqual(r.texto, com + '\n## 2026-12-14\noutro\n');

const crlf = com.replace(/\n/g, '\r\n');
r = T.anexarEntrada(crlf, '2026-12-13', '', 'fim');
assert.strictEqual(r.texto, crlf + '\r\nfim\r\n');
assert.ok(!/[^\r]\n/.test(r.texto));

assert.strictEqual(T.anexarEntrada('', '2026-12-12', '', 'a').texto, '## 2026-12-12\na\n');

const acento = '﻿Ação é “isso” 🙏\r\n';
assert.strictEqual(T.deBase64(T.paraBase64(acento)), acento);
assert.strictEqual(T.paraBase64(acento), Buffer.from(acento).toString('base64'));
assert.strictEqual(T.mesmoFimDeLinha('a\r\nb', 'a\nc'), 'a\r\nc');

const html = T.paraHtml('<img src=x onerror=alert(1)> [[a" onclick="x]] [l](javascript:alert(1))');
assert.ok(!/<img| onclick="|href="javascript/.test(html), html);

console.log('ok: todos os testes passaram');
