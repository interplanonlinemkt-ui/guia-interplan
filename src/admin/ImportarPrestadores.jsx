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
const chaveEnd = (e = '') => semAcento(e).replace(/[^a-z0-9]/g, '');

const DDD_PADRAO = '18';
const normalizarTel = (t) => {
  let d = digitos(t);
  if (d.length === 8 || d.length === 9) d = DDD_PADRAO + d; // sem DDD
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2); // com +55
  return d;
};

const tels = (lista = []) => lista.map(formatarTelefone).join(' · ') || '—';

/** Campos que a substituição troca; o resto (anúncio, nota interna, situação) fica como está */
const CAMPOS = [
  ['nome', 'Nome', (v) => v || '—'],
  ['endereco', 'Endereço', (v) => v || '—'],
  ['bairro', 'Bairro', (v) => v || '—'],
  ['telefones', 'Telefones', tels],
  ['observacao', 'Observação', (v) => v || '—'],
];
const igual = (a, b) => (Array.isArray(a) ? (a || []).join() === (b || []).join() : (a || '').trim() === (b || '').trim());

/** O que muda entre o cadastro atual e a linha da planilha (observação vazia na planilha não apaga a atual) */
function diferencas(atual, novo) {
  return CAMPOS.filter(([campo]) => {
    if (campo === 'observacao' && !novo.observacao) return false;
    return !igual(atual[campo], novo[campo]);
  }).map(([campo, rotulo, fmt]) => ({ campo, rotulo, de: fmt(atual[campo]), para: fmt(novo[campo]) }));
}

export default function ImportarPrestadores({ dados, onFechar, onImportar }) {
  const [linhas, setLinhas] = useState(null);
  const [arquivo, setArquivo] = useState('');
  const [acoes, setAcoes] = useState({}); // índice → 'adicionar' | 'ignorar' | 'manter' | 'substituir'
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);

  // Referências da base atual
  const ref = useMemo(() => {
    const grupoDaEsp = new Map();
    const espCanonica = new Map(); // "cardiologia" → "Cardiologia"
    const cidCanonica = new Map();
    const existentes = new Map(); // nome+cidade → [prestadores]
    dados.prestadores.forEach((p) => {
      if (!grupoDaEsp.has(p.especialidade)) grupoDaEsp.set(p.especialidade, p.grupo);
      espCanonica.set(semAcento(p.especialidade), p.especialidade);
      cidCanonica.set(semAcento(p.cidade), p.cidade);
      const k = chaveNome(p.nome) + '|' + semAcento(p.cidade);
      existentes.set(k, [...(existentes.get(k) || []), p]);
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
      let atual = null;
      let difs = [];
      if (!item.nome || !item.especialidade || !item.cidade) {
        status = 'erro';
        avisos.push('Falta nome, especialidade ou cidade');
      }
      const ruins = item.telefones.filter((t) => t.length !== 10 && t.length !== 11);
      if (ruins.length) avisos.push(`Telefone inválido: ${ruins.join(', ')}`);
      if (!item.telefones.length) avisos.push('Sem telefone');

      const k = chaveNome(item.nome) + '|' + semAcento(item.cidade);
      const mesmoNome = ref.existentes.get(k) || [];
      const mesmaEsp = mesmoNome.filter((p) => semAcento(p.especialidade) === semAcento(especialidade));
      const kLinha = k + '|' + semAcento(especialidade) + '|' + chaveEnd(item.endereco);
      if (status !== 'erro') {
        if (vistos.has(kLinha)) {
          status = 'repetido';
          avisos.push('Repetido dentro da planilha');
        } else if (mesmaEsp.length) {
          // Com mais de um cadastro (ex.: dois endereços), compara com o de mesmo endereço
          atual = mesmaEsp.find((p) => chaveEnd(p.endereco) === chaveEnd(item.endereco)) || mesmaEsp[0];
          difs = diferencas(atual, item);
          status = difs.length ? 'diferente' : 'igual';
          if (mesmaEsp.length > 1) avisos.push(`Há ${mesmaEsp.length} cadastros dele nesta especialidade; comparando com o de ${atual.endereco || 'sem endereço'}`);
        } else if (mesmoNome.length) {
          avisos.push(`Mesmo nome já cadastrado como ${mesmoNome.map((p) => p.especialidade).join(', ')}`);
        }
        if (status === 'novo' && !ref.grupoDaEsp.has(especialidade)) avisos.push('Especialidade nova (vai aparecer no filtro)');
      }
      vistos.add(kLinha);
      return { i, item, status, avisos, atual, difs };
    });
  };

  const acaoPadrao = (status) =>
    ({ novo: 'adicionar', diferente: 'manter', igual: 'manter', repetido: 'ignorar', erro: 'ignorar' })[status];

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
      setAcoes(Object.fromEntries(analisadas.map((l) => [l.i, acaoPadrao(l.status)])));
    } catch (err) {
      setErro(err.message);
      setLinhas(null);
    }
  };

  const definir = (i, acao) => setAcoes((a) => ({ ...a, [i]: acao }));
  const definirTodos = (status, acao) =>
    setAcoes((a) => ({ ...a, ...Object.fromEntries(linhas.filter((l) => l.status === status).map((l) => [l.i, acao])) }));

  const resumo = useMemo(() => {
    if (!linhas) return null;
    const conta = (fn) => linhas.filter(fn).length;
    return {
      novos: conta((l) => l.status === 'novo'),
      diferentes: conta((l) => l.status === 'diferente'),
      iguais: conta((l) => l.status === 'igual'),
      erros: conta((l) => l.status === 'erro' || l.status === 'repetido'),
      adicionar: conta((l) => acoes[l.i] === 'adicionar'),
      substituir: conta((l) => acoes[l.i] === 'substituir'),
    };
  }, [linhas, acoes]);

  const importar = async () => {
    const novos = linhas
      .filter((l) => acoes[l.i] === 'adicionar')
      .map(({ item }) => ({ ...item, id: novoId(item.nome), notaInterna: '', anuncioId: null, ativo: true }));
    const substituicoes = linhas
      .filter((l) => acoes[l.i] === 'substituir' && l.atual)
      .map(({ item, atual }) => ({
        ...atual,
        nome: item.nome,
        endereco: item.endereco,
        bairro: item.bairro,
        telefones: item.telefones,
        observacao: item.observacao || atual.observacao || '',
      }));
    setSalvando(true);
    setErro('');
    try {
      await onImportar(novos, substituicoes);
      onFechar();
    } catch (err) {
      setErro('Erro ao importar: ' + err.message);
      setSalvando(false);
    }
  };

  const total = resumo ? resumo.adicionar + resumo.substituir : 0;
  const textoBotao = resumo
    ? [resumo.adicionar && `adicionar ${resumo.adicionar}`, resumo.substituir && `substituir ${resumo.substituir}`]
        .filter(Boolean)
        .join(' e ')
    : '';

  return (
    <Modal titulo="Importar prestadores" onFechar={onFechar} largura={1180}>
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
              <li>
                Quem já estiver cadastrado (mesmo nome, cidade e especialidade) é detectado. Se os dados forem diferentes,
                você escolhe entre manter o cadastro atual ou substituir pelos dados da planilha.
              </li>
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
            <div className="adm-importar-resumo">
              <span>
                <strong>{arquivo}</strong> · {linhas.length} linha(s):
              </span>
              <span className="adm-selo adm-selo--on">{resumo.novos} novos</span>
              {resumo.diferentes > 0 && <span className="adm-selo adm-selo--alerta">{resumo.diferentes} já cadastrados com dados diferentes</span>}
              {resumo.iguais > 0 && <span className="adm-selo">{resumo.iguais} já cadastrados iguais</span>}
              {resumo.erros > 0 && <span className="adm-selo adm-selo--erro">{resumo.erros} com erro ou repetidos</span>}
              <button type="button" className="adm-link" onClick={() => setLinhas(null)}>
                Trocar arquivo
              </button>
            </div>

            {resumo.diferentes > 0 && (
              <div className="adm-importar-lote">
                <span>Para os {resumo.diferentes} já cadastrados com dados diferentes:</span>
                <button type="button" className="adm-link" onClick={() => definirTodos('diferente', 'manter')}>
                  manter todos os atuais
                </button>
                <button type="button" className="adm-link" onClick={() => definirTodos('diferente', 'substituir')}>
                  substituir todos pela planilha
                </button>
              </div>
            )}

            <div className="adm-tabela-wrap adm-importar-tabela">
              <table className="adm-tabela">
                <thead>
                  <tr>
                    <th>Nome</th>
                    <th>Especialidade</th>
                    <th>Dados da planilha</th>
                    <th>Situação</th>
                    <th>O que fazer</th>
                  </tr>
                </thead>
                <tbody>
                  {linhas.map(({ i, item, status, avisos, difs }) => (
                    <tr key={i} className={`importar--${status} importar--acao-${acoes[i]}`}>
                      <td><strong>{item.nome || '—'}</strong></td>
                      <td>{item.especialidade}</td>
                      <td>
                        {[item.endereco, item.bairro, item.cidade].filter(Boolean).join(' - ')}
                        <div className="adm-importar-tel">{tels(item.telefones)}</div>
                      </td>
                      <td>
                        {status === 'novo' && <span className="adm-selo adm-selo--on">Novo</span>}
                        {status === 'diferente' && <span className="adm-selo adm-selo--alerta">Já cadastrado · dados diferentes</span>}
                        {status === 'igual' && <span className="adm-selo">Já cadastrado · igual</span>}
                        {status === 'repetido' && <span className="adm-selo adm-selo--erro">Repetido</span>}
                        {status === 'erro' && <span className="adm-selo adm-selo--erro">Erro</span>}
                        {difs.length > 0 && (
                          <ul className="adm-importar-difs">
                            {difs.map((d) => (
                              <li key={d.campo}>
                                <strong>{d.rotulo}:</strong> <span className="de">{d.de}</span> → <span className="para">{d.para}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {avisos.map((a) => (
                          <div key={a} className="adm-importar-aviso">{a}</div>
                        ))}
                      </td>
                      <td>
                        {status === 'novo' && (
                          <label className="adm-check adm-check--pequeno">
                            <input
                              type="checkbox"
                              checked={acoes[i] === 'adicionar'}
                              onChange={(e) => definir(i, e.target.checked ? 'adicionar' : 'ignorar')}
                            />
                            Adicionar
                          </label>
                        )}
                        {status === 'diferente' && (
                          <div className="adm-escolha" role="radiogroup" aria-label={`O que fazer com ${item.nome}`}>
                            {[
                              ['manter', 'Manter atual'],
                              ['substituir', 'Substituir'],
                              ['adicionar', 'Adicionar como outro endereço'],
                            ].map(([valor, rotulo]) => (
                              <button
                                key={valor}
                                type="button"
                                role="radio"
                                aria-checked={acoes[i] === valor}
                                className={acoes[i] === valor ? 'ativo' : ''}
                                onClick={() => definir(i, valor)}
                              >
                                {rotulo}
                              </button>
                            ))}
                          </div>
                        )}
                        {status === 'igual' && <span className="adm-importar-nada">Nada a fazer</span>}
                        {(status === 'erro' || status === 'repetido') && <span className="adm-importar-nada">Não será importado</span>}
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
            <button className="botao botao--escuro botao--pequeno" onClick={importar} disabled={salvando || total === 0}>
              {salvando ? 'Gravando…' : total ? `Confirmar: ${textoBotao}` : 'Nada selecionado'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
