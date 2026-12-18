// ia.js — IA do Buscador de Preços (Gemini Lite, plano grátis).
//
// A IA CONFERE TODA LISTA (não só quando o parser falha): lê o texto, compara
// com o parser e corrige. O parser continua publicando, mas a IA é a segunda
// leitura que pega os erros que ele comete com certeza (ex.: condição errada,
// preço errado) — erros que o parser nunca sinalizaria sozinho.
//
// Regras de segurança (nunca quebrar o bot por causa da IA):
// - Preço ou condição diferente no mesmo produto -> vale a IA (mais precisa
//   nesses campos no teste: 0 erro) e a correção vai pro log, pra acompanhar.
// - Produto que só a IA achou -> entra. Produto que só o parser achou -> fica.
// - A cor continua com o parser (officialColor): a IA erra cor, o parser não.
// - Se a IA falhar, estourar a cota, devolver JSON inválido ou não devolver
//   nada válido, o bot segue só com o parser — nada quebra, nada some.
// - Teto de 200 chamadas/dia (a cota grátis do Lite é 500/dia). Se a API der
//   429 (cota esgotada), as chamadas param até o dia seguinte. Se der 503
//   (modelo sobrecarregado) ou erro de rede, tenta de novo até 3 vezes
//   (espera 20s, depois 40s) — cada tentativa conta no teto.
// - Sem gemini_api_key no config.json, ou sem instrucoes-ia-bot.md, a IA fica
//   desligada e o bot trabalha só com o parser.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseLoja, validarRegistros, mesclarListas, serializarRegistro, pegarProblemasValidacao } from './listas.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELO_IA = 'gemini-3.5-flash-lite';
const URL_IA = `https://generativelanguage.googleapis.com/v1beta/models/${MODELO_IA}:generateContent`;
const MAX_CHAMADAS_DIA = 200; // teto de segurança (cota grátis do Lite: 500/dia; a IA agora lê toda lista, ~50/dia)
const TIMEOUT_IA_MS = 60000;
const ARQ_USO = path.join(__dirname, 'ia-uso.json');
const CONDICOES = new Set(['Lacrado', 'Seminovo', 'As-is', 'CPO', 'Swap']);

function hoje() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

// --- controle de uso diário (arquivo próprio; sobrevive a reinício) ---
function lerUso() {
  try {
    const u = JSON.parse(fs.readFileSync(ARQ_USO, 'utf8'));
    if (u && u.dia === hoje() && Number.isFinite(+u.chamadas)) return { dia: u.dia, chamadas: +u.chamadas };
  } catch {}
  return { dia: hoje(), chamadas: 0 };
}
function salvarUso(u) { try { fs.writeFileSync(ARQ_USO, JSON.stringify(u)); } catch {} }
function podeChamar() { return lerUso().chamadas < MAX_CHAMADAS_DIA; }
function registrarChamada() { const u = lerUso(); u.chamadas++; salvarUso(u); }
function travarAteAmanha() { salvarUso({ dia: hoje(), chamadas: MAX_CHAMADAS_DIA }); } // 429: cota esgotada, para até amanhã

export function carregarInstrucoes() {
  try { return fs.readFileSync(path.join(__dirname, 'instrucoes-ia-bot.md'), 'utf8'); }
  catch { return ''; }
}

// chave do PRODUTO (sem preço e sem condição): identifica o mesmo aparelho
// para comparar a leitura do parser com a da IA. Marca FORA, porque a IA e o
// parser usam convenções diferentes de marca ("xiaomi"/"apple" vs "redmi"/"iphone").
// O nome já identifica o produto — é ele que tem que bater.
function chaveProduto(r) { return [r.name || '', r.storage || '', r.ram || '', r.size || '', r.variant || '', r.color || ''].join('|'); }

function textoOuNull(v) {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

// Converte UM registro da IA (JSON) para o formato do parser. Devolve null se inválido.
export function mapearRegistroIA(ai, store, contact) {
  if (!ai || typeof ai !== 'object') return null;
  const nome = textoOuNull(ai.nome);
  const marca = textoOuNull(ai.marca);
  if (!nome || !marca) return null;
  const preco = Number(ai.preco);
  if (!Number.isFinite(preco) || preco <= 0) return null;
  const cond = textoOuNull(ai.condicao);
  if (!cond || !CONDICOES.has(cond)) return null;
  let nomeFinal = nome.toLowerCase();
  const tamRel = textoOuNull(ai.tamanho_relogio);
  if (tamRel) {
    // tamanho de relógio vai no nome (convenção do parser: "watch s11 42mm")
    const t = /mm$/i.test(tamRel) ? tamRel.toLowerCase() : tamRel.toLowerCase() + 'mm';
    if (!nomeFinal.includes(t)) nomeFinal = nomeFinal + ' ' + t;
  }
  const storage = textoOuNull(ai.armazenamento);
  const ram = textoOuNull(ai.ram);
  const size = textoOuNull(ai.tela);
  const variant = textoOuNull(ai.variante);
  const color = textoOuNull(ai.cor);
  // Marca no padrão do parser: a validação só usa `brand` pro cheque de iPhone
  // sem modelo, então o que importa é acertar "iphone". O resto fica com a
  // marca da IA (não afeta validação nem filtro, que ignora a marca).
  const ehIphone = /\biphone\b/i.test(nomeFinal) || /^\s*1[1-8]e?\b/.test(nomeFinal) || /\bduo\b/i.test(nomeFinal);
  return {
    brand: ehIphone ? 'iphone' : marca.toLowerCase(),
    name: nomeFinal,
    storage: storage ? storage.toUpperCase() : null,
    ram: ram ? ram.toUpperCase() : null,
    size: size || null,
    variant: variant || null,
    cond,
    color: color || null,
    price: Math.round(preco),
    store: store || '',
    contact: contact || '',
    raw: '',
  };
}

function extrairJson(texto) {
  let t = String(texto || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim(); // a IA às vezes envolve em ```json
  return JSON.parse(t);
}

// Valida a resposta da IA e devolve os registros no formato do parser.
// Passa pela mesma validação do parser (pisos, modelo de iPhone, lixo no nome).
export function validarRespostaIA(json, store, contact) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.registros)) return [];
  const mapeados = [];
  for (const ai of json.registros) {
    const r = mapearRegistroIA(ai, store, contact);
    if (r) mapeados.push(r);
  }
  if (!mapeados.length) return [];
  const validos = validarRegistros(mapeados);
  const probs = pegarProblemasValidacao(); // drena (não vaza pro dados.json)
  if (probs.length) console.log(`  🤖 IA: validação descartou ${probs.length}: ${probs.join(' | ')}`);
  return validos;
}

// Chama a IA (Gemini Lite) e devolve os registros validados, ou null se falhar.
// `endpoint` é opcional (só pra teste com servidor mock); o padrão é a API do Google.
// RETRY (2026-12-10, pedido do Walter): a API devolve 503 quando o Lite está
// com alta demanda — é temporário, e a segunda tentativa geralmente passa.
// Então, em erro 5xx ou erro de rede/timeout, tenta de novo até 3 vezes,
// esperando 20s e depois 40s. Cada tentativa conta no teto diário (200/dia)
// e o retry para se o teto for atingido. 429 (cota) NÃO tenta de novo —
// trava até amanhã, como antes. Erro 4xx (chave, requisição) também não.
const TENTATIVAS_IA = 3;
const ESPERA_RETRY_MS = [20000, 40000]; // espera antes da 2ª e da 3ª tentativa
function dormir(ms) { return new Promise(r => setTimeout(r, ms)); }

export async function chamarIA(instrucoes, textoLista, loja, apiKey, endpoint) {
  if (!instrucoes || !apiKey) return null;
  const prompt = instrucoes + '\n\n---\n\nLOJA: ' + loja + '\n\n' + textoLista;
  for (let tentativa = 1; tentativa <= TENTATIVAS_IA; tentativa++) {
    if (!podeChamar()) { console.log('  🤖 IA: teto diário atingido, pulando.'); return null; }
    let r;
    try {
      r = await fetch(endpoint || URL_IA, {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0, maxOutputTokens: 65536 } }),
        signal: AbortSignal.timeout(TIMEOUT_IA_MS),
      });
      registrarChamada();
    } catch (e) {
      console.log(`  🤖 IA: erro de rede/timeout (tentativa ${tentativa}/${TENTATIVAS_IA}):`, e.message);
      if (tentativa < TENTATIVAS_IA) { console.log(`  🤖 IA: tentando de novo em ${ESPERA_RETRY_MS[tentativa - 1] / 1000}s...`); await dormir(ESPERA_RETRY_MS[tentativa - 1]); continue; }
      return null;
    }
    if (r.status === 429) { console.log('  🤖 IA: cota esgotada (429) — parando até amanhã.'); travarAteAmanha(); return null; }
    if (r.status >= 500 && r.status <= 599) {
      let detalhe = '';
      try { detalhe = (await r.text()).slice(0, 200); } catch {}
      console.log(`  🤖 IA: API recusou (HTTP ${r.status}) na tentativa ${tentativa}/${TENTATIVAS_IA}: ${detalhe}`);
      if (tentativa < TENTATIVAS_IA) { console.log(`  🤖 IA: tentando de novo em ${ESPERA_RETRY_MS[tentativa - 1] / 1000}s...`); await dormir(ESPERA_RETRY_MS[tentativa - 1]); continue; }
      return null;
    }
    if (!r.ok) {
      let detalhe = '';
      try { detalhe = (await r.text()).slice(0, 200); } catch {}
      console.log(`  🤖 IA: API recusou (HTTP ${r.status}): ${detalhe}`);
      return null;
    }
    try {
      const j = await r.json();
      const texto = j?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
      if (!texto.trim()) { console.log('  🤖 IA: resposta vazia.'); return null; }
      const json = extrairJson(texto);
      const regs = validarRespostaIA(json, loja, '');
      if (!regs.length) { console.log('  🤖 IA: nenhum registro válido na resposta.'); return null; }
      return regs;
    } catch (e) {
      console.log('  🤖 IA: resposta inválida:', e.message);
      return null;
    }
  }
  return null;
}

// IA confere TODA lista: lê o texto, compara com o parser e corrige. Devolve
// o texto final da loja (mesclado). Preço ou condição diferente no mesmo
// produto -> vale a IA (e vai pro log). Produto que só a IA achou -> entra.
// Que só o parser achou -> fica. Sem correções nem novidades, o texto volta
// igual. Se a IA falhar, o parser fica sozinho e nada quebra.
export async function tentarReforcoIA(textoNovo, textoAtualMesclado, loja, contato, instrucoes, apiKey, endpoint) {
  if (!instrucoes || !apiKey) return textoAtualMesclado;
  pegarProblemasValidacao(); // limpa problemas de parses anteriores (ex.: mesclarListas)
  let regsParser = [];
  try {
    regsParser = parseLoja(textoNovo, loja, contato);
    pegarProblemasValidacao(); // drena (o gatilho não depende mais disso)
  } catch (e) {
    console.log('  🤖 IA: parser falhou no texto novo:', e.message);
  }
  const regsIA = await chamarIA(instrucoes, textoNovo, loja, apiKey, endpoint);
  if (!regsIA || !regsIA.length) return textoAtualMesclado;
  const porProduto = new Map();
  for (const r of regsParser) porProduto.set(chaveProduto(r), r);
  let corrigidos = 0, adicionados = 0;
  const finais = [...regsParser];
  const usados = new Set();
  for (const ai of regsIA) {
    let p = porProduto.get(chaveProduto(ai));
    if (p && usados.has(p)) p = null;
    if (!p) {
      // GÊMEO sem variante × com variante (Prata Cell, 18/12/2026): o parser
      // lê a seção "AMERICANO" dos seminovos como Lacrado sem variante e a IA
      // lê Seminovo E-Sim — a chave exata (com variante) não casa e a mesma
      // oferta entrava DUAS vezes. Mesmo produto/preço, um lado sem variante:
      // é o mesmo aparelho, a IA corrige condição e variante no registro do
      // parser em vez de adicionar um gêmeo. Só casa se o candidato for
      // ÚNICO (várias cores no mesmo preço não casam no escuro).
      const base = (r) => r.name === ai.name && (r.storage || '') === (ai.storage || '') &&
        (r.ram || '') === (ai.ram || '') && (r.size || '') === (ai.size || '') &&
        r.price === ai.price && (!r.variant || !ai.variant);
      let candidatos = regsParser.filter(r => !usados.has(r) && base(r) && (r.color || '') === (ai.color || ''));
      if (!candidatos.length) candidatos = regsParser.filter(r => !usados.has(r) && base(r));
      if (candidatos.length === 1) p = candidatos[0];
    }
    if (p) {
      usados.add(p);
      if (p.price !== ai.price) { console.log(`  🤖 IA corrige preço em "${loja}": ${p.name} ${p.color || ''} R$${p.price} -> R$${ai.price}`); p.price = ai.price; corrigidos++; }
      if (p.cond !== ai.cond) { console.log(`  🤖 IA corrige condição em "${loja}": ${p.name} ${p.color || ''} ${p.cond} -> ${ai.cond}`); p.cond = ai.cond; corrigidos++; }
      if (ai.variant && p.variant !== ai.variant) { console.log(`  🤖 IA corrige variante em "${loja}": ${p.name} ${p.color || ''} ${p.variant || 'sem variante'} -> ${ai.variant}`); p.variant = ai.variant; corrigidos++; }
    } else {
      finais.push(ai);
      adicionados++;
    }
  }
  if (!corrigidos && !adicionados) return textoAtualMesclado;
  const textoFinal = finais.map(serializarRegistro).join('\n');
  const merged = mesclarListas(textoAtualMesclado, textoFinal, loja, contato);
  console.log(`  🤖 IA conferiu "${loja}": ${corrigidos} correção(ões), ${adicionados} produto(s) novo(s).`);
  return merged;
}
