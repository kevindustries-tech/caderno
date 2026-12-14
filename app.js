'use strict';
// Caderno: lê e grava as notas direto no repositório do GitHub da pessoa.
// Nada é apagado: toda gravação manda a versão que foi lida (sha); se o arquivo
// mudou nesse meio tempo o GitHub recusa e a tela de conflito aparece.

const $ = s => document.querySelector(s);
const tela = $('#tela');

const guarda = {
  ler(chave, padrao) {
    try { const v = localStorage.getItem('caderno.' + chave); return v === null ? padrao : JSON.parse(v); }
    catch { return padrao; }
  },
  gravar(chave, valor) { localStorage.setItem('caderno.' + chave, JSON.stringify(valor)); },
  apagarTudo() {
    Object.keys(localStorage).filter(k => k.startsWith('caderno.')).forEach(k => localStorage.removeItem(k));
  }
};

const cfg = () => guarda.ler('cfg', null);
const hoje = () => new Date().toLocaleDateString('sv-SE');
const nomeDe = c => c.split('/').pop().replace(/\.md$/i, '');
const pastaDe = c => c.split('/').slice(0, -1).join('/');

function el(tag, attrs = {}, ...filhos) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && k !== 'list') n[k] = v;
    else n.setAttribute(k, v);
  }
  n.append(...filhos.filter(f => f !== null && f !== undefined && f !== false));
  return n;
}

let relogioAviso;
function aviso(msg, tipo = '') {
  const a = $('#aviso');
  clearTimeout(relogioAviso);
  a.textContent = msg;
  a.className = tipo;
  a.hidden = !msg;
  if (msg && tipo !== 'erro') relogioAviso = setTimeout(() => { a.hidden = true; }, 5000);
}

// ---------- GitHub ----------
class Falha extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

async function api(rota, opcoes = {}, c = cfg()) {
  let r;
  try {
    r = await fetch('https://api.github.com/repos/' + c.repo + rota, {
      ...opcoes,
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + c.token,
        'X-GitHub-Api-Version': '2022-11-28'
      }
    });
  } catch { throw new Falha(0, 'Sem internet.'); }
  if (r.ok) return r.json();
  const detalhe = await r.json().then(j => j.message).catch(() => '');
  const msgs = {
    401: 'A chave de acesso não foi aceita (errada ou vencida).',
    403: 'O GitHub negou o acesso. Confira a permissão da chave.',
    404: 'Não encontrado. Confira o repositório, o ramo e a permissão da chave.'
  };
  throw new Falha(r.status, (msgs[r.status] || 'Erro do GitHub ' + r.status) + (detalhe ? ' (' + detalhe + ')' : ''));
}

const rotaArquivo = c => '/contents/' + c.split('/').map(encodeURIComponent).join('/');

async function baixar(caminho) {
  const j = await api(rotaArquivo(caminho) + '?ref=' + encodeURIComponent(cfg().branch));
  let b64 = j.content;
  if (!b64 && j.size) b64 = (await api('/git/blobs/' + j.sha)).content; // arquivo acima de 1 MB
  return { texto: Texto.deBase64(b64 || ''), sha: j.sha };
}

async function subir(caminho, texto, sha, mensagem) {
  const corpo = { message: mensagem, content: Texto.paraBase64(texto), branch: cfg().branch };
  if (sha) corpo.sha = sha;
  const j = await api(rotaArquivo(caminho), { method: 'PUT', body: JSON.stringify(corpo) });
  return j.content.sha;
}

const mensagemDe = caminho => 'Caderno (celular): ' + nomeDe(caminho);
const mudouNoGitHub = e => e.status === 409 || e.status === 422;

async function listar() {
  const j = await api('/git/trees/' + encodeURIComponent(cfg().branch) + '?recursive=1');
  const notas = j.tree
    .filter(i => i.type === 'blob' && /\.md$/i.test(i.path) && !i.path.startsWith('.'))
    .map(i => i.path)
    .sort((a, b) => a.localeCompare(b, 'pt-BR'));
  guarda.gravar('notas', notas);
  seguirMudancas(notas);
  return notas;
}

// Quando uma nota muda de pasta no PC, favoritas, cópias e textos pendentes vão atrás.
function seguirMudancas(notas) {
  if (!notas.length) return;
  const novo = c => Texto.novoCaminho(c, notas);
  const trocarChaves = chave => {
    const antes = guarda.ler(chave, {});
    guarda.gravar(chave, Object.fromEntries(Object.entries(antes).map(([c, v]) => [antes[novo(c)] === undefined ? novo(c) : c, v])));
  };
  guarda.gravar('favoritas', [...new Set(guarda.ler('favoritas', []).map(novo))]);
  trocarChaves('copias');
  trocarChaves('rascunhos');
  guarda.gravar('fila', guarda.ler('fila', []).map(f => ({ ...f, caminho: novo(f.caminho) })));
  Object.keys(localStorage).filter(k => k.startsWith('caderno.entrada.')).forEach(k => {
    const antigo = k.slice('caderno.entrada.'.length), atual = novo(antigo);
    if (atual !== antigo && !localStorage.getItem('caderno.entrada.' + atual)) {
      localStorage.setItem('caderno.entrada.' + atual, localStorage.getItem(k));
      localStorage.removeItem(k);
    }
  });
}

// Cópia local só das favoritas, para ler sem internet.
function lembrar(caminho, dados) {
  if (!guarda.ler('favoritas', []).includes(caminho)) return;
  const copias = guarda.ler('copias', {});
  copias[caminho] = dados;
  try { guarda.gravar('copias', copias); } catch { /* sem espaço: segue sem cópia */ }
}

// ---------- fila de entradas do diário ----------
let enviando = null;
function enviarFila() {
  enviando = enviando || (async () => {
    let erro = null;
    for (const item of guarda.ler('fila', [])) {
      try {
        for (let tentativa = 1; ; tentativa++) {
          let atual;
          try { atual = await baixar(item.caminho); }
          catch (e) {
            if (e.status !== 404 || tentativa > 1) throw e;
            const onde = Texto.novoCaminho(item.caminho, await listar()); // a nota mudou de pasta?
            if (onde === item.caminho) throw e;
            item.caminho = onde;
            continue;
          }
          const r = Texto.anexarEntrada(atual.texto, item.data, item.titulo, item.corpo);
          if (r.jaEstava) break;
          try {
            const sha = await subir(item.caminho, r.texto, atual.sha, mensagemDe(item.caminho));
            lembrar(item.caminho, { texto: r.texto, sha });
            break;
          } catch (e) {
            if (!mudouNoGitHub(e) || tentativa >= 3) throw e;
          }
        }
        guarda.gravar('fila', guarda.ler('fila', []).filter(f => f.id !== item.id));
      } catch (e) {
        erro = e;
        if (e.status === 0 || e.status === 401) break;
      }
    }
    return erro;
  })().finally(() => { enviando = null; });
  return enviando;
}

// Guarda a entrada no aparelho primeiro e só depois tenta enviar.
async function mandarEntrada(caminho, data, titulo, corpo) {
  if (enviando) await enviando;
  const item = { id: Date.now() + '-' + Math.random().toString(36).slice(2), caminho, data, titulo, corpo };
  guarda.gravar('fila', guarda.ler('fila', []).concat(item));
  aviso('Enviando…');
  const erro = await enviarFila();
  const ficou = guarda.ler('fila', []).some(f => f.id === item.id);
  if (ficou) aviso((erro ? erro.message + ' ' : '') + 'Guardado no celular; envio depois.', 'erro');
  else aviso('Texto adicionado em ' + nomeDe(caminho) + '.', 'ok');
  location.hash = ficou ? '' : '#n/' + encodeURIComponent(caminho);
  if (!ficou) rotear();
}

// ---------- telas ----------
function cabecalho(titulo, temVoltar = true) {
  $('#titulo').textContent = titulo;
  $('#voltar').hidden = !temVoltar;
  $('#ajustes').hidden = temVoltar;
}

function telaAjustes() {
  const c = cfg() || { repo: '', branch: 'main', token: '' };
  cabecalho('Ajustes', !!cfg());
  const repo = el('input', { value: c.repo, placeholder: 'usuario/repositorio', autocapitalize: 'none', autocorrect: 'off', spellcheck: false });
  const branch = el('input', { value: c.branch, autocapitalize: 'none', autocorrect: 'off' });
  const token = el('input', { type: 'password', value: c.token, placeholder: 'github_pat_…', autocomplete: 'off' });
  const salvar = el('button', {
    className: 'principal',
    onclick: async () => {
      const novo = { repo: repo.value.trim(), branch: branch.value.trim() || 'main', token: token.value.trim() };
      if (!/^[\w.-]+\/[\w.-]+$/.test(novo.repo) || !novo.token) return aviso('Preencha o repositório (usuario/nome) e a chave.', 'erro');
      salvar.disabled = true;
      aviso('Testando…');
      try {
        const j = await api('', {}, novo);
        if (!j.private && !confirm('Este repositório é PÚBLICO: o que você gravar qualquer pessoa lê. Continuar?')) return;
        guarda.gravar('cfg', novo);
        await listar();
        aviso('Conectado.', 'ok');
        location.hash = '';
      } catch (e) { aviso(e.message, 'erro'); }
      finally { salvar.disabled = false; }
    }
  }, 'Testar e salvar');

  tela.replaceChildren(
    el('label', {}, 'Repositório', repo),
    el('label', {}, 'Ramo', branch),
    el('label', {}, 'Chave de acesso do GitHub', token),
    salvar,
    el('p', { className: 'fraco' }, 'A chave fica só neste aparelho e é enviada apenas ao api.github.com.'),
    cfg() && el('button', {
      className: 'perigo',
      onclick: () => {
        const n = guarda.ler('fila', []).length + Object.keys(guarda.ler('rascunhos', {})).length;
        if (!confirm('Apagar a chave e tudo que o Caderno guardou neste aparelho?' + (n ? ' ATENÇÃO: há ' + n + ' texto(s) não enviado(s) que serão perdidos.' : ''))) return;
        guarda.apagarTudo();
        location.hash = '';
        rotear();
      }
    }, 'Sair e apagar deste aparelho')
  );
}

const linkNota = c => el('a', { className: 'nota', href: '#n/' + encodeURIComponent(c) },
  el('span', {}, nomeDe(c)), el('small', {}, pastaDe(c)));

function telaInicio() {
  cabecalho('Caderno', false);
  let notas = guarda.ler('notas', []);
  const busca = el('input', { type: 'search', placeholder: 'Procurar nota pelo nome', autocorrect: 'off' });
  const lista = el('div');
  const pendentes = el('div');

  function desenhar() {
    const q = busca.value.trim().toLocaleLowerCase('pt-BR');
    const favoritas = guarda.ler('favoritas', []);
    if (q) {
      const achadas = notas.filter(n => n.toLocaleLowerCase('pt-BR').includes(q));
      lista.replaceChildren(...achadas.slice(0, 60).map(linkNota),
        el('p', { className: 'fraco' }, achadas.length ? achadas.length + ' nota(s)' : 'Nada com esse nome.'));
    } else {
      lista.replaceChildren(
        el('h2', {}, 'Favoritas'),
        ...(favoritas.length ? favoritas.map(linkNota)
          : [el('p', { className: 'fraco' }, 'Abra uma nota (ex.: o diário) e toque em ☆ para ela ficar aqui.')]));
    }
    const fila = guarda.ler('fila', []);
    const rascunhos = Object.keys(guarda.ler('rascunhos', {}));
    pendentes.replaceChildren(...(fila.length || rascunhos.length ? [
      el('h2', {}, 'Ainda não enviado'),
      ...fila.map(f => el('a', { className: 'nota', href: '#n/' + encodeURIComponent(f.caminho) },
        el('span', {}, 'Entrada de ' + f.data + (f.titulo ? ' — ' + f.titulo : '')), el('small', {}, nomeDe(f.caminho)))),
      ...rascunhos.map(c => el('a', { className: 'nota', href: '#n/' + encodeURIComponent(c) },
        el('span', {}, 'Rascunho: ' + nomeDe(c)), el('small', {}, 'abra e toque em Salvar'))),
      fila.length ? el('button', { onclick: sincronizar }, 'Enviar entradas agora') : null
    ].filter(Boolean) : []));
  }

  async function sincronizar() {
    if (guarda.ler('fila', []).length) {
      const erro = await enviarFila();
      if (erro) aviso(erro.message + ' O texto continua guardado no celular.', 'erro');
      else aviso('Entradas enviadas.', 'ok');
    }
    try { notas = await listar(); }
    catch (e) { if (e.status !== 0) aviso(e.message, 'erro'); }
    if (busca.isConnected) desenhar();
  }

  busca.addEventListener('input', desenhar);
  tela.replaceChildren(busca, pendentes, lista,
    el('button', { onclick: () => { location.hash = '#nova'; } }, '+ Nova nota'));
  desenhar();
  sincronizar();
}

function telaNova() {
  cabecalho('Nova nota');
  const notas = guarda.ler('notas', []);
  const pastas = [...new Set(notas.map(pastaDe).filter(Boolean))];
  if (!pastas.includes('00 Inbox')) pastas.unshift('00 Inbox');
  const pasta = el('select', {}, ...pastas.map(p => el('option', { value: p }, p)));
  pasta.value = '00 Inbox';
  const nome = el('input', { placeholder: 'Nome da nota' });
  const corpo = el('textarea', { rows: 12, placeholder: 'Texto' });
  const nomeLimpo = () => nome.value.replace(/[\\/:*?"<>|#^[\]]/g, '').trim();
  const igual = t => t.normalize('NFC').toLocaleLowerCase('pt-BR');
  // Nota de mesmo nome na pasta; com a pasta padrão, vale a única com esse nome no vault.
  function existente() {
    const limpo = nomeLimpo();
    if (!limpo) return null;
    const naPasta = notas.find(n => igual(n) === igual(pasta.value + '/' + limpo + '.md'));
    if (naPasta || pasta.value !== '00 Inbox') return naPasta || null;
    const mesmas = notas.filter(n => igual(nomeDe(n)) === igual(limpo));
    return mesmas.length === 1 ? mesmas[0] : null;
  }
  const dica = el('p', { className: 'alerta', hidden: true });
  function atualizar() {
    const ja = existente();
    dica.hidden = !ja;
    dica.textContent = ja ? 'Essa nota já existe em ' + pastaDe(ja) + '. O texto entra no fim do dia de hoje dentro dela; nada é apagado.' : '';
    criar.textContent = ja ? 'Adicionar em ' + nomeDe(ja) : 'Criar';
  }
  const criar = el('button', {
    className: 'principal',
    onclick: async () => {
      const limpo = nomeLimpo();
      if (!limpo) return aviso('Dê um nome para a nota.', 'erro');
      const ja = existente();
      if (ja) {
        if (!corpo.value.trim()) return aviso('Escreva o texto antes de adicionar.', 'erro');
        criar.disabled = true;
        return mandarEntrada(ja, hoje(), '', corpo.value);
      }
      const caminho = pasta.value + '/' + limpo + '.md';
      criar.disabled = true;
      try {
        await subir(caminho, corpo.value + '\n', null, mensagemDe(caminho));
        await listar().catch(() => {});
        aviso('Nota criada.', 'ok');
        location.hash = '#n/' + encodeURIComponent(caminho);
      } catch (e) {
        if (mudouNoGitHub(e)) {
          // A lista guardada estava velha: a nota existe. O botão passa a adicionar nela.
          notas.push(caminho);
          atualizar();
          aviso('Essa nota já existe. Toque de novo para adicionar o texto nela.', 'erro');
        } else aviso(e.message + ' Copie o texto antes de sair.', 'erro');
        criar.disabled = false;
      }
    }
  }, 'Criar');
  nome.addEventListener('input', atualizar);
  pasta.addEventListener('change', atualizar);
  tela.replaceChildren(el('label', {}, 'Pasta', pasta), el('label', {}, 'Nome', nome), dica, corpo, criar);
}

function rascunho(caminho, valor) {
  const todos = guarda.ler('rascunhos', {});
  if (valor) todos[caminho] = valor; else delete todos[caminho];
  guarda.gravar('rascunhos', todos);
}

async function telaNota(caminho) {
  cabecalho(nomeDe(caminho));
  const meu = location.hash;
  tela.replaceChildren(el('p', { className: 'fraco' }, 'Abrindo…'));
  let atual = null, semRede = false;
  try {
    atual = await baixar(caminho);
    lembrar(caminho, atual);
  } catch (e) {
    if (e.status === 404) {
      const notas = await listar().catch(() => null);
      const onde = notas && Texto.novoCaminho(caminho, notas);
      if (onde && onde !== caminho) {
        if (location.hash === meu) location.replace('#n/' + encodeURIComponent(onde));
        return;
      }
      if (notas && !notas.includes(caminho)) e = new Falha(404, 'Essa nota foi apagada ou renomeada no computador.');
    }
    atual = guarda.ler('copias', {})[caminho] || null;
    semRede = true;
    aviso(e.message + (atual ? ' Mostrando a cópia guardada.' : ''), 'erro');
  }
  if (location.hash !== meu) return;

  const guardado = guarda.ler('rascunhos', {})[caminho];
  if (guardado) return editor(caminho, guardado, true);

  const favorita = () => guarda.ler('favoritas', []).includes(caminho);
  const estrela = el('button', {
    onclick: () => {
      let f = guarda.ler('favoritas', []);
      if (favorita()) {
        f = f.filter(c => c !== caminho);
        const copias = guarda.ler('copias', {});
        delete copias[caminho];
        guarda.gravar('copias', copias);
      } else f.push(caminho);
      guarda.gravar('favoritas', f);
      if (atual) lembrar(caminho, atual);
      estrela.textContent = favorita() ? '★ Favorita' : '☆ Favoritar';
    }
  }, favorita() ? '★ Favorita' : '☆ Favoritar');

  const leitura = el('article');
  leitura.innerHTML = atual ? Texto.paraHtml(atual.texto) : '<p>Sem cópia desta nota no aparelho. Você ainda pode escrever uma entrada; ela é enviada quando a internet voltar.</p>';
  leitura.addEventListener('click', ev => {
    const a = ev.target.closest('a[data-nota]');
    if (!a) return;
    ev.preventDefault();
    const alvo = a.dataset.nota.toLocaleLowerCase('pt-BR');
    const achada = guarda.ler('notas', []).find(n => n.replace(/\.md$/i, '').toLocaleLowerCase('pt-BR') === alvo
      || nomeDe(n).toLocaleLowerCase('pt-BR') === alvo);
    if (achada) location.hash = '#n/' + encodeURIComponent(achada);
    else aviso('Essa nota ainda não existe.');
  });

  tela.replaceChildren(
    el('div', { className: 'barra' },
      el('button', { className: 'principal', onclick: () => telaEntrada(caminho) }, '+ Entrada'),
      el('button', {
        disabled: !atual,
        onclick: () => editor(caminho, { texto: atual.texto, sha: atual.sha, base: atual.texto }, false)
      }, 'Editar'),
      estrela),
    leitura);
  if (!semRede) $('#aviso').classList.contains('erro') && aviso('');
}

function telaEntrada(caminho) {
  cabecalho(nomeDe(caminho));
  const chave = 'entrada.' + caminho;
  const salvo = guarda.ler(chave, { titulo: '', corpo: '' });
  const data = el('input', { type: 'date', value: hoje() });
  const titulo = el('input', { placeholder: 'Título (opcional)', value: salvo.titulo });
  const corpo = el('textarea', { rows: 14, placeholder: 'Escreva ou dite aqui', value: salvo.corpo });
  const manter = () => guarda.gravar(chave, { titulo: titulo.value, corpo: corpo.value });
  titulo.addEventListener('input', manter);
  corpo.addEventListener('input', manter);

  const enviar = el('button', {
    className: 'principal',
    onclick: async () => {
      if (!corpo.value.trim()) return aviso('Escreva o texto antes de salvar.', 'erro');
      enviar.disabled = true;
      const envio = mandarEntrada(caminho, data.value || hoje(), titulo.value, corpo.value);
      localStorage.removeItem('caderno.' + chave);
      await envio;
    }
  }, 'Salvar entrada');

  tela.replaceChildren(el('label', {}, 'Data', data), titulo, corpo, enviar,
    el('button', { onclick: () => telaNota(caminho) }, 'Voltar para a nota'));
  corpo.focus();
}

function editor(caminho, estado, recuperado) {
  cabecalho(nomeDe(caminho));
  const campo = el('textarea', { rows: 22, value: estado.texto });
  const inicial = campo.value;
  campo.addEventListener('input', () => {
    if (campo.value === inicial && !recuperado) return rascunho(caminho, null);
    try { rascunho(caminho, { texto: campo.value, sha: estado.sha, base: estado.base }); }
    catch { aviso('O celular ficou sem espaço para o rascunho. Salve agora.', 'erro'); }
  });

  const salvar = el('button', {
    className: 'principal',
    onclick: async () => {
      const texto = Texto.mesmoFimDeLinha(estado.base, campo.value);
      if (texto === estado.base) { rascunho(caminho, null); return telaNota(caminho); }
      rascunho(caminho, { texto, sha: estado.sha, base: estado.base });
      salvar.disabled = true;
      aviso('Enviando…');
      try {
        const sha = await subir(caminho, texto, estado.sha, mensagemDe(caminho));
        lembrar(caminho, { texto, sha });
        rascunho(caminho, null);
        aviso('Salvo no GitHub.', 'ok');
        telaNota(caminho);
      } catch (e) {
        salvar.disabled = false;
        if (mudouNoGitHub(e)) {
          try { return conflito(caminho, texto, await baixar(caminho)); }
          catch (e2) { return aviso(e2.message + ' Seu texto está guardado no celular.', 'erro'); }
        }
        aviso(e.message + ' Seu texto está guardado no celular.', 'erro');
      }
    }
  }, 'Salvar');

  tela.replaceChildren(
    recuperado ? el('p', { className: 'alerta' }, 'Rascunho que ainda não foi enviado.') : '',
    campo, salvar,
    el('button', {
      onclick: () => {
        if ((recuperado || campo.value !== inicial) && !confirm('Descartar o que você escreveu nesta nota?')) return;
        rascunho(caminho, null);
        telaNota(caminho);
      }
    }, 'Cancelar'));
}

function conflito(caminho, meu, doGitHub) {
  cabecalho('Duas versões');
  aviso('');
  const campoMeu = el('textarea', { rows: 10, readOnly: true, value: meu });
  const copia = caminho.replace(/\.md$/i, '') + ' (celular ' + new Date().toLocaleString('sv-SE').replace(/:/g, 'h').slice(0, 16) + ').md';
  tela.replaceChildren(
    el('p', { className: 'alerta' }, 'Esta nota mudou no GitHub enquanto você editava. Nada foi apagado.'),
    el('h2', {}, 'A sua'), campoMeu,
    el('h2', {}, 'A do GitHub'), el('textarea', { rows: 10, readOnly: true, value: doGitHub.texto }),
    el('button', {
      className: 'principal',
      onclick: async ev => {
        ev.target.disabled = true;
        try {
          await subir(copia, meu, null, mensagemDe(copia));
          rascunho(caminho, null);
          await listar().catch(() => {});
          aviso('Sua versão foi salva como cópia.', 'ok');
          location.hash = '#n/' + encodeURIComponent(copia);
        } catch (e) { ev.target.disabled = false; aviso(e.message, 'erro'); }
      }
    }, 'Salvar a minha como cópia'),
    el('button', {
      onclick: () => {
        // Junta à mão: edita a do GitHub com a sua logo abaixo para recortar.
        const junto = doGitHub.texto + '\n\n<<< MINHA VERSÃO (junte o que falta e apague daqui para baixo) >>>\n\n' + meu;
        const estado = { texto: junto, sha: doGitHub.sha, base: doGitHub.texto };
        rascunho(caminho, estado);
        editor(caminho, estado, true);
      }
    }, 'Juntar à mão'),
    el('button', {
      className: 'perigo',
      onclick: () => {
        if (!confirm('Descartar a sua versão e ficar com a do GitHub?')) return;
        rascunho(caminho, null);
        telaNota(caminho);
      }
    }, 'Descartar a minha'));
}

function rotear() {
  const h = location.hash;
  window.scrollTo(0, 0);
  if (!cfg() || h === '#ajustes') return telaAjustes();
  if (h === '#nova') return telaNova();
  if (h.startsWith('#n/')) return telaNota(decodeURIComponent(h.slice(3)));
  telaInicio();
}

window.addEventListener('hashchange', rotear);
window.addEventListener('online', () => { if (cfg()) enviarFila(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
rotear();
