// Funções puras de texto (testáveis no Node). Nada aqui fala com a rede.
(function (raiz) {
  'use strict';

  // UTF-8 <-> base64, mantendo BOM e acentos como estão no arquivo.
  function deBase64(b64) {
    const bin = atob(b64.replace(/\s/g, ''));
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  }
  function paraBase64(texto) {
    const bytes = new TextEncoder().encode(texto);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  // O campo de texto do navegador só usa \n; devolve o \r\n se o arquivo usava.
  function mesmoFimDeLinha(original, editado) {
    const limpo = editado.replace(/\r\n/g, '\n');
    return original.includes('\r\n') ? limpo.replace(/\n/g, '\r\n') : limpo;
  }

  // Coloca uma entrada dentro de "## data" (cria a seção no fim se não existir).
  // Devolve { texto, jaEstava }.
  function anexarEntrada(texto, data, titulo, corpo) {
    const fim = texto.includes('\r\n') ? '\r\n' : '\n';
    const linhas = texto.split(/\r?\n/);
    while (linhas.length && linhas[linhas.length - 1].trim() === '') linhas.pop();

    const bloco = [];
    if (titulo.trim()) bloco.push('### ' + titulo.trim());
    bloco.push(...corpo.replace(/\r\n/g, '\n').replace(/^\n+|\s+$/g, '').split('\n'));

    let inicio = -1, depois = linhas.length, cerca = false;
    for (let i = 0; i < linhas.length; i++) {
      if (/^\s*(```|~~~)/.test(linhas[i])) { cerca = !cerca; continue; }
      if (cerca) continue;
      if (inicio < 0) {
        if (linhas[i].trim() === '## ' + data) inicio = i;
      } else if (/^#{1,2} /.test(linhas[i])) { depois = i; break; }
    }

    if (inicio < 0) {
      const novo = linhas.concat(linhas.length ? [''] : [], ['## ' + data], bloco);
      return { texto: novo.join(fim) + fim, jaEstava: false };
    }

    const secao = linhas.slice(inicio + 1, depois);
    if (('\n' + secao.join('\n') + '\n').includes('\n' + bloco.join('\n') + '\n')) {
      return { texto, jaEstava: true };
    }
    while (secao.length && secao[secao.length - 1].trim() === '') secao.pop();
    const resto = linhas.slice(depois);
    const juntar = secao.length ? secao.concat([''], bloco) : bloco;
    const novo = linhas.slice(0, inicio + 1).concat(juntar, resto.length ? [''] : [], resto);
    return { texto: novo.join(fim) + fim, jaEstava: false };
  }

  const escapar = s => s.replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function linha(s) {
    return escapar(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g,
        (_, nota, apelido) => '<a href="#" data-nota="' + nota.trim() + '">' + (apelido || nota) + '</a>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  }

  // Markdown simples para leitura. Todo o conteúdo é escapado antes.
  function paraHtml(texto) {
    let linhas = texto.replace(/^﻿/, '').split(/\r?\n/);
    const saida = [];
    if (linhas[0] === '---') {
      const f = linhas.indexOf('---', 1);
      if (f > 0) {
        saida.push('<details><summary>propriedades</summary><pre>' + escapar(linhas.slice(1, f).join('\n')) + '</pre></details>');
        linhas = linhas.slice(f + 1);
      }
    }
    let cerca = null;
    for (const l of linhas) {
      if (cerca !== null) {
        if (/^\s*(```|~~~)/.test(l)) { saida.push('<pre>' + escapar(cerca.join('\n')) + '</pre>'); cerca = null; }
        else cerca.push(l);
        continue;
      }
      if (/^\s*(```|~~~)/.test(l)) { cerca = []; continue; }
      let m;
      if (!l.trim()) saida.push('<div class="vazio"></div>');
      else if ((m = l.match(/^(#{1,6}) +(.*)$/))) {
        const n = Math.min(m[1].length + 1, 6);
        saida.push('<h' + n + '>' + linha(m[2]) + '</h' + n + '>');
      } else if ((m = l.match(/^(\s*)[-*+] +\[( |x|X)\] +(.*)$/))) {
        saida.push('<div class="item" data-nivel="' + Math.min(3, m[1].length >> 1) + '">' + (m[2] === ' ' ? '☐ ' : '☑ ') + linha(m[3]) + '</div>');
      } else if ((m = l.match(/^(\s*)[-*+] +(.*)$/))) {
        saida.push('<div class="item" data-nivel="' + Math.min(3, m[1].length >> 1) + '">• ' + linha(m[2]) + '</div>');
      } else if ((m = l.match(/^> ?(.*)$/))) saida.push('<blockquote>' + linha(m[1]) + '</blockquote>');
      else saida.push('<p>' + linha(l) + '</p>');
    }
    if (cerca !== null) saida.push('<pre>' + escapar(cerca.join('\n')) + '</pre>');
    return saida.join('');
  }

  // Nota que mudou de pasta: devolve o caminho novo se houver exatamente uma com o mesmo nome.
  function novoCaminho(caminho, notas) {
    if (notas.includes(caminho)) return caminho;
    const nome = c => c.split('/').pop().normalize('NFC').toLowerCase();
    const mesmas = notas.filter(n => nome(n) === nome(caminho));
    return mesmas.length === 1 ? mesmas[0] : caminho;
  }

  const api = { novoCaminho, deBase64, paraBase64, mesmoFimDeLinha, anexarEntrada, escapar, paraHtml };
  if (typeof module === 'object') module.exports = api;
  else raiz.Texto = api;
})(this);
