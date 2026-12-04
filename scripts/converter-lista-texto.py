"""
Converte uma lista de prestadores copiada do Guia do Usuário (PDF) em
arquivos prontos para a importação em lote do painel ADM.

Uso:
    python3 scripts/converter-lista-texto.py dados/novos/assis-original.txt Assis

Gera, ao lado do arquivo de entrada:
    <nome>.csv   → para conferir/editar no Excel e importar no painel
"""
import csv
import json
import re
import sys
from pathlib import Path

ESPECIALIDADE_EQUIVALENTE = {
    'Clínicas Radiológicas e Ultrassonografia': 'Diagnóstico por Imagem',
    'Farmácias': 'Farmácia',
    'Laboratórios': 'Laboratório de Análises Clínicas',
    'Nutricionista': 'Nutrição',
    'Ortopedia': 'Ortopedia e Traumatologia',
    'Óticas': 'Ótica',
}

# Letras cirílicas que parecem latinas (aparecem quando o PDF é copiado)
CIRILICO = str.maketrans('аеорсухАЕОРСТХНКМВ', 'aeopcyxAEOPCTXHKMB')

DDD_PADRAO = '18'


def telefones(texto):
    nums = []
    for parte in re.split(r'\bou\b|/|;', texto):
        d = re.sub(r'\D', '', parte)
        if not d:
            continue
        if len(d) in (8, 9):  # sem DDD
            d = DDD_PADRAO + d
        nums.append(d)
    return nums


def eh_rodape(linha):
    return 'Central de Atendimento' in linha or re.fullmatch(r'\d{1,3}', linha)


def eh_endereco(linha):
    return re.match(r'^(R|Av|Rua|Trav|Al|Pç|Praça|Rod)\.?\s', linha) is not None


def converter(caminho, cidade):
    linhas = [l.strip().translate(CIRILICO) for l in Path(caminho).read_text(encoding='utf-8').splitlines()]
    linhas = [l for l in linhas if l and not eh_rodape(l)]

    # 1ª linha costuma ser o nome da cidade
    if linhas and linhas[0].upper() == cidade.upper():
        linhas = linhas[1:]

    # Junta telefones que quebraram para a linha de baixo
    juntas = []
    for l in linhas:
        if l.startswith('(') and juntas:
            juntas[-1] += ' ' + l
        else:
            juntas.append(l)

    registros, avisos = [], []
    especialidade, nome_pendente = None, None
    for l in juntas:
        tem_tel = re.search(r'\(([^()]*\d[^()]*)\)\s*$', l)
        tem_hifen = ' - ' in l

        if not tem_tel and not tem_hifen and not eh_endereco(l):
            if nome_pendente is None and (l[:3] in ('Dr.', 'Dra') or l.isupper()):
                nome_pendente = l  # nome sozinho; endereços vêm nas linhas de baixo
                continue
            especialidade = l
            nome_pendente = None
            continue

        tels = telefones(tem_tel.group(1)) if tem_tel else []
        corpo = l[: tem_tel.start()].strip().rstrip('-').strip() if tem_tel else l

        partes = [p.strip() for p in corpo.split(' - ') if p.strip()]
        if eh_endereco(partes[0]) and nome_pendente:
            nome = nome_pendente
        else:
            # O nome vai até o primeiro pedaço que parece endereço
            # (ex.: "CEPRO - CENTRO DE RADIOLOGIA - R. José Bonifácio, 59 - Centro")
            i = next((k for k, p in enumerate(partes) if k > 0 and eh_endereco(p)), 1)
            nome = ' - '.join(partes[:i])
            partes = partes[i:]
            nome_pendente = None

        endereco = partes[0] if partes else ''
        bairro = partes[-1] if len(partes) > 1 else ''

        esp = ESPECIALIDADE_EQUIVALENTE.get(especialidade, especialidade)
        registros.append({
            'nome': nome,
            'especialidade': esp,
            'cidade': cidade,
            'endereco': endereco,
            'bairro': bairro,
            'telefone1': tels[0] if len(tels) > 0 else '',
            'telefone2': tels[1] if len(tels) > 1 else '',
            'telefone3': tels[2] if len(tels) > 2 else '',
            'observacao': '',
        })
        if not tels:
            avisos.append(f'Sem telefone: {nome}')
        for t in tels:
            if len(t) not in (10, 11):
                avisos.append(f'Telefone com dígitos estranhos ({t}): {nome}')
    return registros, avisos


if __name__ == '__main__':
    entrada, cidade = sys.argv[1], sys.argv[2]
    regs, avisos = converter(entrada, cidade)
    saida = Path(entrada).with_name(Path(entrada).stem.replace('-original', '') + '.csv')
    with open(saida, 'w', newline='', encoding='utf-8-sig') as f:  # utf-8-sig: o Excel abre com acentos certos
        w = csv.DictWriter(f, fieldnames=list(regs[0].keys()), delimiter=';')
        w.writeheader()
        w.writerows(regs)
    print(f'{len(regs)} prestadores → {saida}')
    for a in avisos:
        print('  aviso:', a)
