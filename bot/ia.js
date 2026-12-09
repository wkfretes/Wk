// ia.js — reforço de IA do Buscador de Preços (Gemini Lite, plano grátis).
//
// O parser (listas.js) continua sendo o PRINCIPAL. A IA só entra quando o parser
// falha numa lista nova: 0 registros, ou linhas descartadas (problemas de
// validação). A IA lê o texto cru da lista e devolve registros; eles viram texto
// no mesmo formato do parser (serializarRegistro) e entram na mescla normal da
// loja — o resto do fluxo (site, listas, alertas) não muda.
//
// Regras de segurança (nunca quebrar o bot por causa da IA):
// - A IA só COMPLETA: registros que o parser já achou são ignorados, nunca
//   sobrescritos. A IA nunca muda um preço que o parser encontrou.
// - Toda resposta passa pela validação do parser (validarRegistros): pisos,
//   modelo de iPhone, lixo no nome. Registro inválido é descartado.
// - Se a IA falhar, estourar a cota, devolver JSON inválido ou não devolver
//   nada válido, o bot segue só com o parser — nada quebra, nada some.
// - Teto de 100 chamadas/dia (a cota grátis do Lite é 500/dia). Se a API der
//   429 (cota esgotada), as chamadas param até o dia seguinte.
// - Sem gemini_api_key no config.json, ou sem instrucoes-ia-bot.md, a IA fica
//   desligada e o bot trabalha só com o parser.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseLoja, validarRegistros, mesclarListas, serializarRegistro, pegarProblemasValidacao } from './listas.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELO_IA = 'gemini-3.5-flash-lite';
const URL_IA = `https://generativelanguage.googleapis.com/v1beta/models/${MODELO_IA}:generateContent`;
const MAX_CHAMADAS_DIA = 100; // teto de segurança (cota grátis do Lite: 500/dia)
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

// chave de comparação (filtro "a IA só completa"): marca FORA, porque a IA e o
// parser usam convenções diferentes de marca ("xiaomi"/"apple" vs "redmi"/"iphone").
// O nome já identifica o produto — é ele que tem que bater.
function chave(r) { return [r.name || '', r.storage || '', r.ram || '', r.size || '', r.variant || '', r.cond || '', r.color || ''].join('|'); }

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
export async function chamarIA(instrucoes, textoLista, loja, apiKey, endpoint) {
  if (!instrucoes || !apiKey) return null;
  if (!podeChamar()) { console.log('  🤖 IA: teto diário atingido, pulando.'); return null; }
  const prompt = instrucoes + '\n\n---\n\nLOJA: ' + loja + '\n\n' + textoLista;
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
    console.log('  🤖 IA: erro de rede/timeout:', e.message);
    return null;
  }
  if (r.status === 429) { console.log('  🤖 IA: cota esgotada (429) — parando até amanhã.'); travarAteAmanha(); return null; }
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

// Reforço de IA para UMA lista nova. Devolve o texto final da loja (mesclado).
// Só chama a IA quando o parser falhou: 0 registros, ou linhas descartadas.
// Os registros da IA que o parser já achou são ignorados (a IA só COMPLETA).
export async function tentarReforcoIA(textoNovo, textoAtualMesclado, loja, contato, instrucoes, apiKey, endpoint) {
  if (!instrucoes || !apiKey) return textoAtualMesclado;
  pegarProblemasValidacao(); // limpa problemas de parses anteriores (ex.: mesclarListas)
  let regsParser = [];
  let problemas = [];
  try {
    regsParser = parseLoja(textoNovo, loja, contato);
    problemas = pegarProblemasValidacao();
  } catch (e) {
    console.log('  🤖 IA: parser falhou no texto novo:', e.message);
    problemas = ['parser falhou'];
  }
  if (regsParser.length > 0 && problemas.length === 0) return textoAtualMesclado;
  console.log(`  🤖 IA: parser falhou em "${loja}" (${regsParser.length} registros, ${problemas.length} problema(s)) — chamando o Lite...`);
  if (problemas.length) console.log(`     problemas: ${problemas.join(' | ')}`);
  const regsIA = await chamarIA(instrucoes, textoNovo, loja, apiKey, endpoint);
  if (!regsIA || !regsIA.length) return textoAtualMesclado;
  const chavesParser = new Set(regsParser.map(chave));
  const novos = regsIA.filter(r => !chavesParser.has(chave(r)));
  if (!novos.length) { console.log('  🤖 IA: nada novo — o parser já tinha tudo.'); return textoAtualMesclado; }
  const aiTexto = novos.map(serializarRegistro).join('\n');
  const final = mesclarListas(textoAtualMesclado, aiTexto, loja, contato);
  console.log(`  🤖 IA: +${novos.length} registro(s) recuperado(s) em "${loja}" (ex.: ${novos.slice(0, 3).map(r => r.name + ' R$' + r.price).join(', ')}).`);
  return final;
}
