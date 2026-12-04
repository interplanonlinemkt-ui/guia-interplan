// Leitura e escrita de CSV simples (compatível com o Excel em português, que usa ";")

/** Lê um CSV e devolve uma lista de objetos usando a 1ª linha como cabeçalho */
export function lerCsv(texto) {
  texto = texto.replace(/^﻿/, ''); // BOM do Excel
  const primeira = texto.split(/\r?\n/, 1)[0] || '';
  const sep = (primeira.match(/;/g) || []).length >= (primeira.match(/,/g) || []).length ? ';' : ',';

  const linhas = [];
  let campo = '', linha = [], aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (aspas) {
      if (c === '"' && texto[i + 1] === '"') (campo += '"', i++);
      else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) (linha.push(campo), (campo = ''));
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      linha.push(campo);
      linhas.push(linha);
      (linha = []), (campo = '');
    } else campo += c;
  }
  if (campo || linha.length) (linha.push(campo), linhas.push(linha));

  const cab = (linhas.shift() || []).map((h) =>
    h.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '')
  );
  return linhas
    .filter((l) => l.some((v) => v.trim()))
    .map((l) => Object.fromEntries(cab.map((h, i) => [h, (l[i] || '').trim()])));
}

/** Gera um CSV (separado por ";", com BOM para o Excel abrir os acentos certos) */
export function gerarCsv(colunas, linhas) {
  const esc = (v) => {
    const s = String(v ?? '');
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [colunas.join(';'), ...linhas.map((l) => colunas.map((c) => esc(l[c])).join(';'))].join('\r\n');
}

export function baixarArquivo(nome, conteudo, tipo = 'text/csv;charset=utf-8') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
