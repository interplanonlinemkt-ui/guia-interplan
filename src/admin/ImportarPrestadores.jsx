import { useMemo, useState } from 'react';
import Modal from '../components/Modal';
import { lerCsv, gerarCsv, baixarArquivo } from './csv';
import { novoId } from './servico';
import { digitos, semAcento, formatarTelefone } from '../lib/texto';

const COLUNAS = ['nome', 'especialidade', 'cidade', 'endereco', 'bairro', 'telefone1', 'telefone2', 'telefone3', 'observacao'];

const EXEMPLO = [
  {
    nome: 'Dra. Maria da Silva', especialidade: 'Cardiologia', cidade: 'Assis', endereco: 'Av. Rui Barbosa, 1303',
    bairro: 'Centro', telefone1: '(18) 3302-0044', telefone2: '(18) 99999-0000', telefone3: '', observacao: '',
  },
];

/** Chave para achar duplicados: ignora acentos, Dr./Dra., pontuação e espaços */
const chaveNome = (n = '') => semAcento(n).replace(/^\s*dra?\.?\s+/, '').replace(/[^a-z0-9]/g, '');

const DDD_PADRAO = '18';
const normalizarTel = (t) => {
  let d = digitos(t);
  if (d.length === 8 || d.length === 9) d = DDD_PADRAO + d; // sem DDD
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2); // com +55
  return d;
};

export default function ImportarPrestadores({ dados, onFechar, onImportar }) {
  const [linhas, setLinhas] = useState(null);
  const [arquivo, setArquivo] = useState('');
  const [marcados, setMarcados] = useState(new Set());
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);

  // Referências da base atual
  const ref = useMemo(() => {
    const grupoDaEsp = new Map();
    const espCanonica = new Map(); // "cardiologia" → "Cardiologia"
    const cidCanonica = new Map();
    const existentes = new Map(); // nome+cidade → [especialidades]
    dados.prestadores.forEach((p) => {
      if (!grupoDaEsp.has(p.especialidade)) grupoDaEsp.set(p.especialidade, p.grupo);
      espCanonica.set(semAcento(p.especialidade), p.especialidade);
      cidCanonica.set(semAcento(p.cidade), p.cidade);
      const k = chaveNome(p.nome) + '|' + semAcento(p.cidade);
      existentes.set(k, [...(existentes.get(k) || []), p.especialidade]);
    });
    return { grupoDaEsp, espCanonica, cidCanonica, existentes };
  }, [dados.prestadores]);

  const analisar = (brutas) => {
    const vistos = new Set();
    return brutas.map((r, i) => {
      const especialidade = ref.espCanonica.get(semAcento(r.especialidade)) || r.especialidade;
      const cidade = ref.cidCanonica.get(semAcento(r.cidade)) || r.cidade;
      const telefones = [r.telefone1, r.telefone2, r.telefone3, r.telefone].filter(Boolean).map(normalizarTel);
      const item = {
        nome: r.nome, especialidade, cidade, endereco: r.endereco || '', bairro: r.bairro || '',
        telefones: [...new Set(telefones)], observacao: r.observacao || '',
        grupo: r.grupo || ref.grupoDaEsp.get(especialidade) || 'outros',
      };

      const avisos = [];
      let status = 'novo';
      if (!item.nome || !item.especialidade || !item.cidade) {
        status = 'erro';
        avisos.push('Falta nome, especialidade ou cidade');
      }
      const ruins = item.telefones.filter((t) => t.length !== 10 && t.length !== 11);
      if (ruins.length) avisos.push(`Telefone inválido: ${ruins.join(', ')}`);
      if (!item.telefones.length) avisos.push('Sem telefone');

      const k = chaveNome(item.nome) + '|' + semAcento(item.cidade);
      const espExistentes = ref.existentes.get(k) || [];
      const kLinha = k + '|' + semAcento(especialidade) + '|' + semAcento(item.endereco);
      if (status !== 'erro') {
        if (espExistentes.some((e) => semAcento(e) === semAcento(especialidade))) {
          status = 'existe';
          avisos.push('Já cadastrado nesta cidade e especialidade');
        } else if (vistos.has(kLinha)) {
          status = 'existe';
          avisos.push('Repetido dentro da planilha');
        } else if (espExistentes.length) {
          avisos.push(`Mesmo nome já cadastrado como ${espExistentes.join(', ')}`);
        }
        if (!ref.grupoDaEsp.has(especialidade)) avisos.push('Especialidade nova (vai aparecer no filtro)');
      }
      vistos.add(kLinha);
      return { i, item, status, avisos };
    });
  };

  const escolher = async (e) => {
    const arq = e.target.files?.[0];
    e.target.value = '';
    if (!arq) return;
    setErro('');
    try {
      // Excel pode salvar em UTF-8 ou no padrão antigo do Windows; tenta os dois
      const bytes = await arq.arrayBuffer();
      let texto;
      try {
        texto = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        texto = new TextDecoder('windows-1252').decode(bytes);
      }
      const brutas = lerCsv(texto);
      if (!brutas.length) throw new Error('A planilha está vazia.');
      if (!('nome' in brutas[0]) || !('especialidade' in brutas[0])) {
        throw new Error('Não encontrei as colunas "nome" e "especialidade". Use o modelo.');
      }
      const analisadas = analisar(brutas);
      setLinhas(analisadas);
      setArquivo(arq.name);
      setMarcados(new Set(analisadas.filter((l) => l.status === 'novo').map((l) => l.i)));
    } catch (err) {
      setErro(err.message);
      setLinhas(null);
    }
  };

  const alternar = (i) =>
    setMarcados((m) => {
      const n = new Set(m);
      n.has(i) ? n.delete(i) : n.add(i);
      return n;
    });

  const importar = async () => {
    const itens = linhas
      .filter((l) => marcados.has(l.i))
      .map(({ item }) => ({ ...item, id: novoId(item.nome), notaInterna: '', anuncioId: null, ativo: true }));
    setSalvando(true);
    setErro('');
    try {
      await onImportar(itens);
      onFechar();
    } catch (err) {
      setErro('Erro ao importar: ' + err.message);
      setSalvando(false);
    }
  };

  const contagem = linhas
    ? {
        novos: linhas.filter((l) => l.status === 'novo').length,
        existe: linhas.filter((l) => l.status === 'existe').length,
        erro: linhas.filter((l) => l.status === 'erro').length,
      }
    : null;

  return (
    <Modal titulo="Importar prestadores" onFechar={onFechar} largura={1100}>
      <div className="adm-form adm-form--modal">
        <h2>Importar prestadores em lote</h2>

        {!linhas && (
          <div className="adm-importar-passos">
            <p>
              Monte uma planilha no Excel com as colunas abaixo (uma linha por prestador), salve como{' '}
              <strong>CSV</strong> e envie aqui. Antes de gravar, você vê a prévia e escolhe o que entra.
            </p>
            <p className="adm-codigo">{COLUNAS.join(' ; ')}</p>
            <ul className="adm-dicas">
              <li>Telefones podem ir com ou sem formatação. Sem DDD, o sistema assume (18).</li>
              <li>Celulares ganham o botão de WhatsApp automaticamente.</li>
              <li>Quem já estiver cadastrado (mesmo nome, cidade e especialidade) é detectado e fica desmarcado.</li>
            </ul>
            <div className="adm-importar-botoes">
              <button
                type="button"
                className="botao botao--contorno botao--pequeno"
                onClick={() => baixarArquivo('modelo-prestadores.csv', gerarCsv(COLUNAS, EXEMPLO))}
              >
                Baixar modelo (CSV)
              </button>
              <label className="botao botao--escuro botao--pequeno adm-upload">
                Escolher planilha (.csv)
                <input type="file" accept=".csv,text/csv" onChange={escolher} />
              </label>
            </div>
          </div>
        )}

        {linhas && (
          <>
            <p className="adm-importar-resumo">
              <strong>{arquivo}</strong> · {linhas.length} linha(s):{' '}
              <span className="adm-selo adm-selo--on">{contagem.novos} novos</span>
              {contagem.existe > 0 && <span className="adm-selo">{contagem.existe} já cadastrados</span>}
              {contagem.erro > 0 && <span className="adm-selo adm-selo--erro">{contagem.erro} com erro</span>}
              <button type="button" className="adm-link" onClick={() => setLinhas(null)}>
                Trocar arquivo
              </button>
            </p>
            <div className="adm-tabela-wrap adm-importar-tabela">
              <table className="adm-tabela">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        aria-label="Marcar todos"
                        checked={marcados.size > 0 && marcados.size === linhas.filter((l) => l.status !== 'erro').length}
                        onChange={(e) =>
                          setMarcados(e.target.checked ? new Set(linhas.filter((l) => l.status !== 'erro').map((l) => l.i)) : new Set())
                        }
                      />
                    </th>
                    <th>Nome</th>
                    <th>Especialidade</th>
                    <th>Endereço</th>
                    <th>Telefones</th>
                    <th>Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {linhas.map(({ i, item, status, avisos }) => (
                    <tr key={i} className={`importar--${status}`} onClick={() => status !== 'erro' && alternar(i)}>
                      <td>
                        <input
                          type="checkbox"
                          checked={marcados.has(i)}
                          disabled={status === 'erro'}
                          onChange={() => alternar(i)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Importar ${item.nome}`}
                        />
                      </td>
                      <td><strong>{item.nome || '—'}</strong></td>
                      <td>{item.especialidade}</td>
                      <td>{[item.endereco, item.bairro, item.cidade].filter(Boolean).join(' - ')}</td>
                      <td>{item.telefones.map(formatarTelefone).join(' · ') || '—'}</td>
                      <td>
                        {status === 'novo' && <span className="adm-selo adm-selo--on">Novo</span>}
                        {status === 'existe' && <span className="adm-selo">Já existe</span>}
                        {status === 'erro' && <span className="adm-selo adm-selo--erro">Erro</span>}
                        {avisos.map((a) => (
                          <div key={a} className="adm-importar-aviso">{a}</div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {erro && <p className="adm-erro" role="alert">{erro}</p>}

        <div className="adm-form__acoes">
          <button type="button" className="botao botao--contorno botao--pequeno" onClick={onFechar}>
            Cancelar
          </button>
          {linhas && (
            <button className="botao botao--escuro botao--pequeno" onClick={importar} disabled={salvando || marcados.size === 0}>
              {salvando ? 'Importando…' : `Adicionar ${marcados.size} prestador(es)`}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
