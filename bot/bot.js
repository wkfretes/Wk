// bot.js — escuta os grupos do WhatsApp e PUBLICA o banco (dados.json) no seu GitHub.
// O GitHub Pages serve o dados.json pro site, que atualiza sozinho — acessível de qualquer lugar.
// Roda num PC que fica ligado.
//
// ⚠️ Usa biblioteca não-oficial (Baileys): pode violar os Termos do WhatsApp e banir o número.
// Use SOMENTE um número dedicado. O bot só ESCUTA o WhatsApp — não envia nada por lá.

import './silence.js';   // PRIMEIRO de todos: silencia o ruído "Bad MAC" da libsignal
import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion }
  from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import pino from 'pino';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { gerarListas, gerarListasOutros, menoresPrecos, brl, formatarFone, parseLoja, pegarProblemasValidacao, mesclarListas } from './listas.js';
import { tentarReforcoIA, carregarInstrucoes } from './ia.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE = path.join(__dirname, 'estado.json');

// ---------- CONFIG ----------
let CFG;
try { const raw=fs.readFileSync(path.join(__dirname,'config.json'),'utf8').replace(/^\uFEFF/,''); CFG = JSON.parse(raw); }
catch(e) { console.error('❌ Erro no config.json:', e.message, '— confira vírgulas e aspas (o arquivo existe, mas o JSON está inválido).'); process.exit(1); }
for (const k of ['github_token','github_owner','github_repo']) {
  if (!CFG[k] || String(CFG[k]).includes('COLE_')) { console.error(`❌ Preencha "${k}" no config.json.`); process.exit(1); }
}
const BRANCH = CFG.github_branch || 'main';
const GH_PATH = CFG.github_path || 'dados.json';
const GRUPOS_ALVO = CFG.grupos_alvo || [];
const MIN_INTERVALO_MS = (CFG.minutos_entre_envios || 3) * 60 * 1000;
const GRUPO_DESTINO_NOME = CFG.grupo_destino || 'lista de transmissão';
const MARGEM_VENDA = (CFG.margem_venda ?? 50);
const PUBLICAR_LISTAS = CFG.publicar_listas !== false;
const HORARIOS_LISTAS = CFG.horarios_listas || ['11:00','12:00','15:00'];
const API = `https://api.github.com/repos/${CFG.github_owner}/${CFG.github_repo}/contents/${encodeURIComponent(GH_PATH).replace(/%2F/g,'/')}`;
// ---------- SUPABASE (login do site) ----------
// O bot também grava o dados.json na tabela buscador_dados (id=1) do Supabase,
// de onde o site passa a ler (só quem está logado e aprovado vê os preços).
// A chave SECRET (service_role) vem do config.json — nunca vai no código.
// Sem ela, o bot só avisa e continua publicando no GitHub normalmente.
const SUPABASE_URL = 'https://gzuenkdwiwyjqgomlsqh.supabase.co';
const SUPABASE_KEY = (CFG.supabase_service_key && !String(CFG.supabase_service_key).includes('COLE_'))
  ? String(CFG.supabase_service_key) : '';
let avisoSupabaseJaDado=false;
// ----------------------------

// ---------- IA DE REFORÇO (Gemini Lite, plano grátis) ----------
// O parser continua sendo o principal. A IA só entra quando o parser falha
// numa lista (0 registros ou linhas descartadas) — ver ia.js. A chave vem do
// config.json (gemini_api_key); sem ela, a IA fica desligada e o bot segue só
// com o parser. As instruções vêm de instrucoes-ia-bot.md, que a Joia atualiza
// pelo auto-update junto com os outros arquivos.
// ------------------------------------------------------
const GEMINI_KEY = (CFG.gemini_api_key && !String(CFG.gemini_api_key).includes('COLE_')) ? String(CFG.gemini_api_key) : '';
const INSTRUCOES_IA = carregarInstrucoes();
if (!GEMINI_KEY) console.log('  ℹ️ IA desligada: sem gemini_api_key no config.json — o parser trabalha sozinho.');
else if (!INSTRUCOES_IA) console.log('  ⚠️ IA desligada: instrucoes-ia-bot.md não encontrado — o parser trabalha sozinho.');
else console.log('  🤖 IA ligada (Gemini Lite, grátis): confere todas as listas.');

// data LOCAL (não UTC) — importante para o reset das 23:00 bater com o horário daqui
function hoje(){ const d=new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
let estado = (()=>{ try{ const e=JSON.parse(fs.readFileSync(STATE,'utf8'));
  const ultimas=e.ultimasListas||null; // o que já foi enviado fica lembrado mesmo após reinício
  if(e.dia!==hoje()) return {dia:hoje(),lojas:{},ultimasListas:ultimas,ultimoReset:null,ultimosPrecos:null,alertasPendentes:null};
  for(const k in (e.lojas||{})){ const c=e.lojas[k].contact; if(c && !ehFoneValido(c)) e.lojas[k].contact=''; } // tira LID/ número quebrado
  const lojasLimpas=dedupLojasMap(e.lojas||{}); // mesma lista chegada 2x (LID + telefone) vira uma loja só
  return {dia:e.dia, lojas:lojasLimpas, ultimasListas:ultimas, ultimoReset:e.ultimoReset||null, ultimosPrecos:e.ultimosPrecos||null, alertasPendentes:e.alertasPendentes||null}; }catch{ return {dia:hoje(),lojas:{},ultimasListas:null,ultimoReset:null,ultimosPrecos:null,alertasPendentes:null}; } })();
function salvarEstado(){ try{ fs.writeFileSync(STATE, JSON.stringify(estado)); }catch{} }

// ---------- CONTATOS PADRÃO (contatos.json) ----------
// Números que o Walter salvou no painel do site. O bot não enxerga o painel
// (fica só no navegador dele), então o contatos.json deixa esses números como
// FALLBACK: quando o WhatsApp não entrega o telefone (LID), o bot usa o daqui.
// O número oficial é o de quem postou a lista (regra do Walter, 09/12/2026);
// o contatos.json só entra quando o resolvedor não devolve nada, e nunca
// sobrescreve o número que o WhatsApp já entregou (ver aplicarContatos).
// Formato: { "NOME DA LOJA": "5511999999999" } — só dígitos, com DDI.
// A chave é o nome da loja; a comparação ignora acento, maiúscula e pontuação.
// Pra mudar o número de uma loja sem número resolvido, edita o contatos.json
// e reinicia o bot (não precisa mexer no código).
let CONTATOS = {};
try { CONTATOS = JSON.parse(fs.readFileSync(path.join(__dirname, 'contatos.json'), 'utf8')); } catch {}
function normContato(s){ return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9 ]/g,' ').replace(/\s+/g,' ').trim(); }
function contatoPadrao(nome){
  const n = normContato(nome);
  for (const [k, v] of Object.entries(CONTATOS)){
    if (normContato(k) === n){ const d = soDigitos(v); if (d && ehFoneValido(d)) return d; }
  }
  return '';
}
// aplica os contatos padrão às lojas que ainda NÃO têm número.
// O contatos.json é FALLBACK (regra do Walter, 09/12/2026): o número oficial é o
// de quem postou a lista (o que o WhatsApp entregou). Por isso NÃO sobrescreve
// o contato que já existe — só preenche quando está vazio (ex.: o resolvedor
// não devolveu nada, ou o número guardado era LID/quebrado e foi limpo acima).
function aplicarContatos(){ for (const k in estado.lojas){ const e = estado.lojas[k]; if(e.contact) continue; const c = contatoPadrao(e.store); if (c) e.contact = '+'+c; } }
aplicarContatos(); salvarEstado();

// ---------- CORREÇÃO ÚNICA 2026-12-09: EMILIO SHOP — lacrados que eram seminovo ----------
// A lista da EMILIO de 09/12 ("CHEGUO SEMI NOVO 🇺🇸", 31 iPhones) foi lida como
// Lacrado porque o cabeçalho não era reconhecido pelo parser. O Walter confirmou
// que ela NÃO postou lista de lacrado hoje — os 24 iPhones "Lacrado" dela no
// estado são todos seminovo lidos errado (conferido item a item contra a lista
// colada: 24/24). Reclassifica esses iPhones pra Seminovo no texto guardado.
// Roda uma só vez (arquivo marcador); depois disso o parser corrigido + a
// mescla cuidam das próximas listas sozinhos.
try{
  const MARCA_EMILIO=path.join(__dirname,'.fix-emilio-lacrado-20261209');
  if(!fs.existsSync(MARCA_EMILIO)){
    let mudou=false;
    for(const k in estado.lojas){
      const e=estado.lojas[k];
      if(!e || !/EMILIO/i.test(e.store||'')) continue;
      const linhas=String(e.text||'').split('\n');
      const novas=linhas.map(ln=>{
        if(/iphone/i.test(ln) && /\bLacrado\b/.test(ln)){ mudou=true; return ln.replace(/\bLacrado\b/,'Seminovo'); }
        return ln;
      });
      if(mudou) e.text=novas.join('\n');
    }
    if(mudou){ salvarEstado(); console.log('  🔧 correção EMILIO: iPhones Lacrado -> Seminovo (lista 09/12 era toda seminovo)'); }
    try{ fs.writeFileSync(MARCA_EMILIO,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ correção EMILIO falhou:', err.message); }
// ------------------------------------------------------

// ---------- CORREÇÃO ÚNICA 2026-12-09: MacBook Pro 14" lido como iPhone 15 ----------
// A HYH posta o MacBook Pro 14" em linhas sem a palavra "MacBook" (só tela 14",
// RAM, cor e preço), e o parser colava essas linhas no header do iPhone 15,
// criando "iphone 15 128GB 14"" (R$ 8.200–22.100) no estado. O parser já foi
// corrigido (não cola mais), mas o texto guardado no estado.json ainda tem as
// 6 linhas erradas — e o bot republica o estado, revertendo o conserto feito
// direto no Supabase/GitHub. Reclassifica essas linhas pra "macbook pro 14"".
// Roda uma só vez (arquivo marcador).
try{
  const MARCA_MB14=path.join(__dirname,'.fix-macbook14-20261209');
  if(!fs.existsSync(MARCA_MB14)){
    let mudou=false;
    for(const k in estado.lojas){
      const e=estado.lojas[k];
      if(!e || !e.text) continue;
      const linhas=String(e.text).split('\n');
      const novas=linhas.map(ln=>{
        const m=ln.match(/^iphone 15 128GB( 16GB RAM)? (14") /);
        if(m){ mudou=true; return 'macbook pro'+(m[1]||'')+' '+m[2]+' '+ln.slice(m[0].length); }
        return ln;
      });
      if(mudou) e.text=novas.join('\n');
    }
    if(mudou){ salvarEstado(); console.log('  🔧 correção MacBook Pro 14": "iphone 15 128GB 14\\"" -> "macbook pro 14\\""'); }
    try{ fs.writeFileSync(MARCA_MB14,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ correção MacBook Pro 14" falhou:', err.message); }
// ------------------------------------------------------

// ---------- CORREÇÃO ÚNICA 2026-12-09: Pro Phone — iPhones ASIS lidos como Lacrado ----------
// A Pro Phone tem uma lista "APPLE VITRINE ASIS" (7 iPhones) e uma "APPLE VITRINE"
// (6 iPhones). Os da VITRINE foram lidos certo como Seminovo, mas os 7 da ASIS
// foram lidos como Lacrado porque a palavra "ASIS" na linha do modelo não era
// propagada pras linhas de cor/preço. O Walter confirmou pelos prints que os 7
// são As-is (o de R$ 6.440 e o de R$ 6.500 são os dois 17 Pro 256GB Laranja —
// As-is e vitrine). Reclassifica os 7 pra As-is no estado do servidor.
// Roda uma só vez (arquivo marcador).
try{
  // ATENÇÃO: o marcador mudou (.fix-prophone-asis7-...) porque a primeira versão
  // desta migração (.fix-prophone-asis-20261209) só corrigia o R$ 6.440 e já
  // criou o marcador no servidor — com o mesmo nome, o bot pularia os outros 6.
  const MARCA_PP=path.join(__dirname,'.fix-prophone-asis7-20261209');
  if(!fs.existsSync(MARCA_PP)){
    const PP_ASIS=[
      'iphone 17 pro max 512GB Azul-intenso Lacrado R$ 7890',
      'iphone 17 pro max 512GB Prateado Lacrado R$ 7890',
      'iphone 17 pro max 512GB Laranja-cósmico Lacrado R$ 7890',
      'iphone 17 pro max 256GB Laranja-cósmico Lacrado R$ 6750',
      'iphone 17 pro 256GB Azul-intenso Lacrado R$ 6550',
      'iphone 17 pro 256GB Prateado Lacrado R$ 6700',
      'iphone 17 pro 256GB Laranja-cósmico Lacrado R$ 6440',
    ];
    let mudou=false;
    for(const k in estado.lojas){
      const e=estado.lojas[k];
      if(!e || !/pro phone/i.test(e.store||'')) continue;
      const linhas=String(e.text||'').split('\n');
      const novas=linhas.map(ln=>{
        if(PP_ASIS.includes(ln)){ mudou=true; return ln.replace(/\bLacrado\b/,'As-is'); }
        return ln;
      });
      if(mudou) e.text=novas.join('\n');
    }
    if(mudou){ salvarEstado(); console.log('  🔧 correção Pro Phone: 7 iPhones ASIS Lacrado -> As-is'); }
    try{ fs.writeFileSync(MARCA_PP,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ correção Pro Phone falhou:', err.message); }
// ------------------------------------------------------

// ---------- CORREÇÃO ÚNICA 2026-12-09: HYH — Smart Folio lido como iPad Air ----------
// A HYH tem um Smart Folio (capa pro iPad Air 13") por R$ 980, mas o título
// "SMART FOLIO" vinha numa linha sozinha e o parser ignorava o título, lendo
// a linha de baixo ("iPad Air 13\" Preto R$ 980") como se fosse o tablet.
// O Walter confirmou que é um Smart Folio, uma capa. O parser já foi corrigido
// (prefixo de acessório), mas o texto guardado no estado ainda tem a linha
// errada. Renomeia ela pra "smart folio ipad air 13\"".
// Roda uma só vez (arquivo marcador).
try{
  const MARCA_SF=path.join(__dirname,'.fix-smartfolio-20261209');
  if(!fs.existsSync(MARCA_SF)){
    let mudou=false;
    for(const k in estado.lojas){
      const e=estado.lojas[k];
      if(!e || !/hyh/i.test(e.store||'')) continue;
      const linhas=String(e.text||'').split('\n');
      const novas=linhas.map(ln=>{
        if(ln==='ipad air 13" Preto Lacrado R$ 980'){ mudou=true; return 'smart folio ipad air 13" Preto Lacrado R$ 980'; }
        return ln;
      });
      if(mudou) e.text=novas.join('\n');
    }
    if(mudou){ salvarEstado(); console.log('  🔧 correção HYH: "ipad air 13\\" R$ 980" -> "smart folio ipad air 13\\" R$ 980"'); }
    try{ fs.writeFileSync(MARCA_SF,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ correção Smart Folio falhou:', err.message); }
// ------------------------------------------------------

// ---------- CORREÇÃO ÚNICA 2026-12-09: PRO PHONE — G17, Redmi 17 fantasma, MI e Xiaomi duplicado ----------
// O parser antigo não reconhecia "MI 15T PRO"/"MI 15"/"MI 17" nem "HONOR": os preços
// do MI 15T PRO (GRAY 4750, GOLD 5050) grudaram no Redmi 17 6GB como Grafite/Dourado,
// e os MI sumiram do site. O G17 ficou com 7 cores a mais (de cabeçalhos não
// reconhecidos depois dele) e o Roxo com R$ 875 em vez de 890. O nome "Xiaomi Robo
// Xiaomi H50 Pro" e "Xiaomi Aspiradora Xiaomi" saíram com "xiaomi" duas vezes
// (o prefixo era adicionado mesmo quando o nome já tinha "xiaomi").
// O parser já foi corrigido (MI/HONOR reconhecidos, "com camera leica" fora do
// nome, prefixo só quando o nome não contém a marca), mas o texto guardado no
// estado ainda tem as linhas erradas. Corrige o texto da Pro Phone.
// Roda uma só vez (arquivo marcador).
try{
  const MARCA_MI=path.join(__dirname,'.fix-prophone-mi-g17-20261209');
  if(!fs.existsSync(MARCA_MI)){
    const REMOVER=[
      'motorola g17 4g 256GB 4GB RAM Azul Lacrado R$ 875',
      'motorola g17 4g 256GB 4GB RAM Preto Lacrado R$ 875',
      'motorola g17 4g 256GB 4GB RAM Grafite Lacrado R$ 1060',
      'motorola g17 4g 256GB 4GB RAM Branco Lacrado R$ 1220',
      'motorola g17 4g 256GB 4GB RAM Verde Lacrado R$ 1220',
      'motorola g17 4g 256GB 4GB RAM Titânio Lacrado R$ 2470',
      'motorola g17 4g 256GB 4GB RAM Laranja Lacrado R$ 2470',
      'redmi 17 256GB 6GB RAM Grafite Lacrado R$ 4750',
      'redmi 17 256GB 6GB RAM Dourado Lacrado R$ 5050',
    ];
    const RENOMEAR={
      'xiaomi aspiradora xiaomi Lacrado R$ 2030':'xiaomi aspiradora Lacrado R$ 2030',
      'xiaomi aspiradora xiaomi Branco Lacrado R$ 2000':'xiaomi aspiradora Branco Lacrado R$ 2000',
      'xiaomi aspiradora xiaomi Preto Lacrado R$ 2880':'xiaomi aspiradora Preto Lacrado R$ 2880',
      'xiaomi robo xiaomi h50 pro Lacrado R$ 285':'xiaomi robo h50 pro Lacrado R$ 285',
      'xiaomi robo xiaomi h50 pro Preto Lacrado R$ 590':'xiaomi robo h50 pro Preto Lacrado R$ 590',
      'xiaomi robo xiaomi h50 pro Branco Lacrado R$ 590':'xiaomi robo h50 pro Branco Lacrado R$ 590',
    };
    const MI=[
      'xiaomi mi 15t pro 256GB 12GB RAM Grafite Lacrado R$ 4750',
      'xiaomi mi 15t pro 512GB 12GB RAM Dourado Lacrado R$ 5050',
      'xiaomi mi 15 5g 512GB 12GB RAM Verde Lacrado R$ 5150',
      'xiaomi mi 17t 5g 512GB 12GB RAM Roxo Lacrado R$ 4250',
      'xiaomi mi 17 5g 512GB 12GB RAM Azul Lacrado R$ 5850',
    ];
    let mudou=false;
    for(const k in estado.lojas){
      const e=estado.lojas[k];
      if(!e || !/pro phone/i.test(e.store||'')) continue;
      let linhas=String(e.text||'').split('\n');
      const antes=linhas.length;
      linhas=linhas.filter(ln=>!REMOVER.includes(ln));
      linhas=linhas.map(ln=>{
        if(ln==='motorola g17 4g 256GB 4GB RAM Roxo Lacrado R$ 875'){ mudou=true; return 'motorola g17 4g 256GB 4GB RAM Roxo Lacrado R$ 890'; }
        if(RENOMEAR[ln]){ mudou=true; return RENOMEAR[ln]; }
        return ln;
      });
      if(linhas.length!==antes) mudou=true;
      const temMI=linhas.some(ln=>ln.startsWith('xiaomi mi 15t pro'));
      if(!temMI){
        const idx=linhas.findIndex(ln=>ln==='redmi 17 256GB 6GB RAM Roxo Lacrado R$ 1430');
        if(idx>=0) linhas.splice(idx+1,0,...MI); else linhas.push(...MI);
        mudou=true;
      }
      if(mudou) e.text=linhas.join('\n');
    }
    if(mudou){ salvarEstado(); console.log('  🔧 correção Pro Phone: G17/MI/Xiaomi (9 removidos, Roxo 890, 5 MI, 6 renomeados)'); }
    try{ fs.writeFileSync(MARCA_MI,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ correção Pro Phone MI/G17 falhou:', err.message); }
// ------------------------------------------------------

// ---------- CORREÇÃO ÚNICA 2026-12-09: PRO PHONE — aspirador/robô Xiaomi ----------
// O parser antigo não reconhecia "WIHTE" (erro de WHITE) como cor, não reconhecia
// aspirador/robô sem a palavra "xiaomi" e rejeitava nomes com 6+ palavras: todos os
// preços colapsavam num "aspiradora" genérico e os robôs (S40, H40, H50...) sumiam.
// O texto guardado tinha só "xiaomi aspiradora" (2030/2000/2880) e "xiaomi robo h50 pro"
// (285/590/590 — preços que não existem na lista). O parser já foi corrigido
// (marca própria 'robo', modelo preservado, WIHTE=Branco, voltagem fora do nome),
// mas o texto guardado no estado ainda tem as linhas erradas. Substitui pelas 15
// certas (10 aspiradores + 5 robôs, marca 'robo', aba "Robôs Xiaomi").
// Roda uma só vez (arquivo marcador).
try{
  const MARCA_RB=path.join(__dirname,'.fix-prophone-robo-20261209');
  if(!fs.existsSync(MARCA_RB)){
    const REMOVER_RB=[
      'xiaomi aspiradora Lacrado R$ 2030',
      'xiaomi aspiradora Branco Lacrado R$ 2000',
      'xiaomi aspiradora Preto Lacrado R$ 2880',
      'xiaomi robo h50 pro Lacrado R$ 285',
      'xiaomi robo h50 pro Preto Lacrado R$ 590',
      'xiaomi robo h50 pro Branco Lacrado R$ 590',
    ];
    const NOVOS_RB=[
      'aspirador x10 Branco Lacrado R$ 2030',
      'aspirador s20 Preto Lacrado R$ 2000',
      'aspirador s20 Branco Lacrado R$ 2000',
      'aspirador s20 plus Preto Lacrado R$ 2880',
      'aspirador s20 plus Branco Lacrado R$ 2880',
      'aspirador x20 plus Branco Lacrado R$ 3900',
      'aspirador x20 plus Branco Lacrado R$ 4150',
      'aspirador h50 pro Branco Lacrado R$ 3700',
      'aspirador x20 max Preto Lacrado R$ 5300',
      'aspirador x20 max Branco Lacrado R$ 5300',
      'robo s40 Branco Lacrado R$ 1350',
      'robo s40 pro Branco Lacrado R$ 1950',
      'robo h40 Branco Lacrado R$ 1750',
      'robo h50 Branco Lacrado R$ 2450',
      'robo h50 pro Branco Lacrado R$ 3450',
    ];
    let mudou=false;
    for(const k in estado.lojas){
      const e=estado.lojas[k];
      if(!e || !/pro phone/i.test(e.store||'')) continue;
      let linhas=String(e.text||'').split('\n');
      const antes=linhas.length;
      linhas=linhas.filter(ln=>!REMOVER_RB.includes(ln));
      if(linhas.length!==antes) mudou=true;
      const temRB=linhas.some(ln=>ln.startsWith('aspirador x10 Branco'));
      if(!temRB){
        const idx=linhas.findIndex(ln=>ln==='redmi smart pen Lacrado R$ 540');
        if(idx>=0) linhas.splice(idx+1,0,...NOVOS_RB); else linhas.push(...NOVOS_RB);
        mudou=true;
      }
      if(mudou) e.text=linhas.join('\n');
    }
    if(mudou){ salvarEstado(); console.log('  🔧 correção Pro Phone: aspirador/robô Xiaomi (6 removidos, 15 adicionados, marca robo)'); }
    try{ fs.writeFileSync(MARCA_RB,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ correção Pro Phone robo falhou:', err.message); }
// ------------------------------------------------------


// ---------- JNB MANUAL (lista das 08:45 de 10/12/2026, adicionada à mão) ----------
// A JNB postou às 08:45 mas o pareceLista descartou (preço sem R$). A lista foi
// adicionada manualmente ao Supabase/GitHub; esta migração garante que o bot
// não a apague na próxima publicação. Número oficial 5511965555554 (Isabella,
// confirmado pelo Walter em 10/12/2026) — a chave é o telefone, então quando a
// JNB repostar desse número o bot mescla na mesma entrada, sem duplicar.
try{
  const MARCA_JNB=path.join(__dirname,'.fix-jnb-manual-20261210');
  if(!fs.existsSync(MARCA_JNB)){
    const JNB_TEXTO=[
    "iphone 12 128GB Preto Seminovo R$ 1350",
    "iphone 12 128GB Branco Seminovo R$ 1350",
    "iphone 12 128GB Roxo Seminovo R$ 1350",
    "iphone 12 pro 128GB Laranja Seminovo R$ 1750",
    "iphone 12 pro 128GB Azul Seminovo R$ 1750",
    "iphone 12 pro 128GB Branco Seminovo R$ 1750",
    "iphone 12 pro 128GB Preto Seminovo R$ 1750",
    "iphone 12 pro max 128GB Branco Seminovo R$ 2150",
    "iphone 12 pro max 128GB Laranja Seminovo R$ 2150",
    "iphone 13 128GB Branco Seminovo R$ 1750",
    "iphone 13 128GB Preto Seminovo R$ 1750",
    "iphone 13 128GB Azul Seminovo R$ 1750",
    "iphone 13 pro 128GB Preto Seminovo R$ 2300",
    "iphone 13 pro 128GB Branco Seminovo R$ 2300",
    "iphone 13 pro 256GB Preto Seminovo R$ 2550",
    "iphone 13 pro 256GB Branco Seminovo R$ 2590",
    "iphone 13 pro max 128GB Azul Seminovo R$ 2590",
    "iphone 13 pro max 128GB Branco Seminovo R$ 2590",
    "iphone 13 pro max 128GB Laranja Seminovo R$ 2590",
    "iphone 13 pro max 128GB Preto Seminovo R$ 2590",
    "iphone 14 128GB Preto Seminovo R$ 1850",
    "iphone 14 128GB Branco Seminovo R$ 1850",
    "iphone 14 128GB Azul Seminovo R$ 1850",
    "iphone 14 128GB Vermelho Seminovo R$ 1850",
    "iphone 14 plus 128GB Roxo Seminovo R$ 2200",
    "iphone 14 plus 128GB Vermelho Seminovo R$ 2200",
    "iphone 14 plus 128GB Azul Seminovo R$ 2200",
    "iphone 14 plus 128GB Preto Seminovo R$ 1700",
    "iphone 14 pro 128GB Roxo Seminovo R$ 2500",
    "iphone 14 pro 128GB Laranja Seminovo R$ 2650",
    "iphone 14 pro 128GB Branco Seminovo R$ 2650",
    "iphone 14 pro max 128GB Roxo Seminovo R$ 2990",
    "iphone 14 pro max 128GB Branco Seminovo R$ 2990",
    "iphone 14 pro max 128GB Laranja Seminovo R$ 2990",
    "iphone 14 pro max 128GB Preto Seminovo R$ 2990",
    "iphone 14 pro max 256GB Preto Seminovo R$ 3200",
    "iphone 14 pro max 256GB Branco Seminovo R$ 3200",
    "iphone 14 pro max 256GB Roxo Seminovo R$ 3200",
    "iphone 14 pro max 256GB Laranja Seminovo R$ 3200",
    "iphone 15 128GB Azul Seminovo R$ 2550",
    "iphone 15 128GB Rosa Seminovo R$ 2550",
    "iphone 15 128GB Preto Seminovo R$ 2550",
    "iphone 15 plus 128GB Preto Seminovo R$ 2490",
    "iphone 15 pro 128GB Titânio Branco Seminovo R$ 3250",
    "iphone 15 pro 128GB Titânio Preto Seminovo R$ 3250",
    "iphone 15 pro 256GB Titânio Branco Seminovo R$ 3600",
    "iphone 15 pro 256GB Titânio Preto Seminovo R$ 3600",
    "iphone 15 pro max 256GB Titânio Branco Seminovo R$ 3900",
    "iphone 15 pro max 256GB Titânio Preto Seminovo R$ 3900",
    "iphone 15 pro max 256GB Grafite Seminovo R$ 3900",
    "iphone 15 pro max 512GB Grafite Seminovo R$ 4000",
    "iphone 16 128GB Branco Seminovo R$ 3550",
    "iphone 16 128GB Preto Seminovo R$ 3550",
    "iphone 16 pro 128GB Titânio Branco Seminovo R$ 3900",
    "iphone 16 pro 128GB Titânio Preto Seminovo R$ 3900",
    "iphone 16 pro max 256GB Titânio Preto Seminovo R$ 4800",
    "iphone 16 pro max 256GB Laranja Seminovo R$ 4800",
    "iphone 16 pro max 256GB Titânio Branco Seminovo R$ 4800",
    "iphone 16 pro max 256GB Grafite Seminovo R$ 4800",
    "iphone 14 plus 128GB Preto Seminovo R$ 1700"
    ].join('\n');
    const jaTem=Object.values(estado.lojas||{}).some(e=>/jnb/i.test(e.store||''));
    if(!jaTem){
      // Chave = telefone oficial (5511965555554, da Isabella): quando a JNB
      // repostar desse número, o bot acha esta entrada e mescla, sem duplicar.
      estado.lojas['5511965555554']={ store:'JNB CELULARES', contact:'5511965555554', text:JNB_TEXTO, at:Date.now(), grupo:'' };
      salvarEstado();
      console.log('  🔧 JNB manual adicionada (60 iPhones seminovos, lista das 08:45)');
    }
    try{ fs.writeFileSync(MARCA_JNB,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ migração JNB manual falhou:', err.message); }
// ------------------------------------------------------


// ---------- H3 AIRPODS PRO 3 (condicao corrigida a pedido do Walter em 10/12/2026) ----------
// Os 2 AirPods Pro 3 da H3 (R$ 1350) entraram como Seminovo, mas sao novos
// (lacrado). O parser classificou como Seminovo sozinho — a IA nao mexeu na
// condicao e as linhas isoladas leem Lacrado, entao a causa esta no contexto
// da lista crua. Corrige o dado gravado para Lacrado; o texto serializado
// passa a dizer Lacrado, entao a releitura nao volta para Seminovo.
try{
  const MARCA_AP3=path.join(__dirname,'.fix-h3-airpods3-20261210');
  if(!fs.existsSync(MARCA_AP3)){
    for(const k of Object.keys(estado.lojas||{})){
      const e=estado.lojas[k];
      if(!e || !e.text) continue;
      const antes=e.text;
      e.text=e.text.split('\n').map(l=>{
        if(/airpods pro 3/i.test(l) && /Seminovo/i.test(l)) return l.replace(/Seminovo/i,'Lacrado');
        return l;
      }).join('\n');
      if(e.text!==antes) console.log('🔧 H3 AirPods Pro 3 corrigido para Lacrado');
    }
    salvarEstado();
    fs.writeFileSync(MARCA_AP3,'ok');
  }
}catch(e){ console.log('migração H3 AirPods Pro 3 falhou:', e.message); }

// ---------- H3 CONTATO (numero oficial confirmado pelo Walter em 10/12/2026) ----------
// O bot derivou o telefone da H3 com um 0 extra (5959942947010); o numero certo
// do Paraguai (595) e 595994294701 (12 digitos). Corrige o contato ja gravado
// no estado e garante que a proxima resolucao use o numero certo.
try{
  const MARCA_H3=path.join(__dirname,'.fix-h3-contato-20261210');
  if(!fs.existsSync(MARCA_H3)){
    for(const k of Object.keys(estado.lojas||{})){
      const e=estado.lojas[k];
      if(e && (String(e.store||'').toUpperCase().includes('H3') || String(e.contact||'').replace(/\D/g,'')==='5959942947010')){
        e.contact='595994294701';
        console.log('🔧 H3 contato corrigido para 595994294701');
      }
    }
    salvarEstado();
    fs.writeFileSync(MARCA_H3,'ok');
  }
}catch(e){ console.log('migração H3 contato falhou:', e.message); }

// ---------- MCSP MANUAL (lista de 10/12/2026 ~09:35, adicionada à mão) ----------
// A mcsp postou e o bot não capturou (mensagem não chegou ao bot — ver log).
// Lista adicionada manualmente ao Supabase/GitHub; esta migração garante que o
// bot não a apague na próxima publicação. Número oficial 96170233277 (Líbano,
// confirmado pelo Walter em 10/12/2026) — a chave é o telefone, então quando a
// mcsp repostar desse número o bot mescla na mesma entrada, sem duplicar.
try{
  const MARCA_MCSP=path.join(__dirname,'.fix-mcsp-manual-20261210');
  if(!fs.existsSync(MARCA_MCSP)){
    const MCSP_TEXTO=[
    "iphone 18 pro max 256GB Bordô Lacrado R$ 8800",
    "iphone 18 pro max 256GB Glacial Lacrado R$ 8600",
    "iphone 18 pro max 256GB Prateado Lacrado R$ 8700",
    "iphone duo 256GB Branco-estrela Lacrado R$ 14100",
    "iphone duo 256GB Céu Noturno Lacrado R$ 13950",
    "iphone 17 pro max 512GB Laranja-cósmico Lacrado R$ 8200",
    "iphone 17 pro max 512GB Azul-intenso Lacrado R$ 8500",
    "iphone 17 pro max 256GB Laranja-cósmico Lacrado R$ 7350",
    "iphone 16 pro max 256GB Titânio Branco CPO R$ 6500",
    "iphone 16 pro max 256GB Titânio Preto CPO R$ 6500",
    "iphone 15 128GB Rosa Lacrado R$ 3700",
    "iphone 15 256GB Rosa Lacrado R$ 4150",
    "iphone 15 pro 128GB Titânio Preto CPO R$ 4750",
    "iphone 15 pro 128GB Titânio Branco CPO R$ 4750",
    "iphone 15 pro 256GB Titânio Preto CPO R$ 5000",
    "iphone 15 pro 256GB Titânio Branco CPO R$ 5000",
    "iphone 13 128GB Preto CPO R$ 2890",
    "iphone 13 128GB Preto CPO R$ 2700",
    "iphone 13 128GB Grafite CPO R$ 2700",
    "galaxy watch 8 Lacrado R$ 1200",
    "galaxy watch 8 Lacrado R$ 1200",
    "iphone 12 128GB Preto Seminovo R$ 1300",
    "iphone 12 128GB Azul Seminovo R$ 1300",
    "iphone 12 pro 256GB Dourado Seminovo R$ 1690",
    "iphone 12 pro 256GB Azul Seminovo R$ 1690",
    "iphone 12 pro 256GB Preto Seminovo R$ 1690",
    "iphone 12 pro 256GB Branco Seminovo R$ 1690",
    "iphone 12 pro max 128GB Azul Seminovo R$ 1880",
    "iphone 12 pro max 128GB Preto Seminovo R$ 1880",
    "iphone 12 pro max 256GB Azul Seminovo R$ 2200",
    "iphone 12 pro max 256GB Preto Seminovo R$ 2200",
    "iphone 13 128GB Preto Seminovo R$ 1550",
    "iphone 13 128GB Vermelho Seminovo R$ 1550",
    "iphone 13 128GB Azul Seminovo R$ 1550",
    "iphone 13 128GB Verde Seminovo R$ 1550",
    "iphone 13 pro 128GB Preto Seminovo R$ 2200",
    "iphone 13 pro 128GB Azul Seminovo R$ 2200",
    "iphone 13 pro 128GB Verde Seminovo R$ 2200",
    "iphone 13 pro 256GB Azul Seminovo R$ 2300",
    "iphone 13 pro 256GB Preto Seminovo R$ 2300",
    "iphone 13 pro max 128GB Azul Seminovo R$ 2490",
    "iphone 13 pro max 128GB Dourado Seminovo R$ 2490",
    "iphone 13 pro max 128GB Preto Seminovo R$ 2490",
    "iphone 13 pro max 128GB Verde Seminovo R$ 2490",
    "iphone 13 pro max 256GB Azul Seminovo R$ 2650",
    "iphone 13 pro max 256GB Preto Seminovo R$ 2650",
    "iphone 13 pro max 256GB Verde Seminovo R$ 2650",
    "iphone 13 pro max 512GB Verde Seminovo R$ 2750",
    "iphone 13 pro max 512GB Azul Seminovo R$ 2750",
    "iphone 13 pro max 512GB Preto Seminovo R$ 2750",
    "iphone 13 pro max 512GB Dourado Seminovo R$ 2750",
    "iphone 14 128GB Preto Seminovo R$ 1730",
    "iphone 14 128GB Amarelo Seminovo R$ 1730",
    "iphone 14 128GB Azul Seminovo R$ 1730",
    "iphone 14 128GB Vermelho Seminovo R$ 1730",
    "iphone 14 128GB Branco Seminovo R$ 1800",
    "iphone 14 128GB Branco As-is R$ 1800",
    "iphone 14 plus 128GB Roxo Seminovo R$ 1890",
    "iphone 14 plus 128GB Azul Seminovo R$ 1890",
    "iphone 14 plus 128GB Preto Seminovo R$ 1890",
    "iphone 14 plus 128GB Vermelho Seminovo R$ 1890",
    "iphone 14 plus 128GB Amarelo Seminovo R$ 1890",
    "iphone 14 pro 128GB Roxo Seminovo R$ 2490",
    "iphone 14 pro 128GB Preto Seminovo R$ 2490",
    "iphone 14 pro 256GB Dourado Seminovo R$ 2600",
    "iphone 14 pro 256GB Preto Seminovo R$ 2600",
    "iphone 14 pro 256GB Roxo Seminovo R$ 2600",
    "iphone 14 pro 256GB Branco Seminovo R$ 2600",
    "iphone 14 pro 512GB Preto Seminovo R$ 2700",
    "iphone 14 pro 512GB Branco Seminovo R$ 2700",
    "iphone 14 pro 512GB Dourado Seminovo R$ 2700",
    "iphone 14 pro 512GB Roxo Seminovo R$ 2700",
    "iphone 14 pro max 128GB Preto Seminovo R$ 2850",
    "iphone 14 pro max 128GB Roxo Seminovo R$ 2850",
    "iphone 15 128GB Preto Seminovo R$ 2450",
    "iphone 15 128GB Amarelo Seminovo R$ 2450",
    "iphone 15 128GB Verde Seminovo R$ 2450",
    "iphone 15 128GB Preto As-is R$ 2950",
    "iphone 15 plus 128GB Preto Seminovo R$ 2700",
    "iphone 15 pro 128GB Titânio Azul Seminovo R$ 3050",
    "iphone 15 pro 128GB Titânio Preto Seminovo R$ 3050",
    "iphone 15 pro 256GB Titânio Azul Seminovo R$ 3250",
    "iphone 15 pro 256GB Titânio Preto Seminovo R$ 3250",
    "iphone 15 pro max 256GB Titânio Azul Seminovo R$ 3650",
    "iphone 15 pro max 256GB Titânio Preto Seminovo R$ 3650",
    "iphone 15 pro max 512GB Titânio Preto Seminovo R$ 3880",
    "iphone 16 pro 128GB Titânio Preto Seminovo R$ 3840",
    "iphone 16 pro max 256GB Titânio Deserto Seminovo R$ 4600",
    "iphone 17 pro 256GB Laranja-cósmico Seminovo R$ 6200",
    "iphone 17 pro 256GB Laranja-cósmico As-is R$ 6200",
    "kingkong mini 4 128GB 6GB RAM Preto Lacrado R$ 1090",
    "kingkong es 128GB 6GB RAM Preto Lacrado R$ 920",
    "kingkong es pro 64GB 6GB RAM Preto Lacrado R$ 799",
    "kingkong dura 128GB 8GB RAM Preto Lacrado R$ 1250",
    "kingkong dura 128GB 8GB RAM Verde Lacrado R$ 1250",
    "kingkong e1 128GB 6GB RAM Preto Lacrado R$ 920",
    "kingkong es3 256GB 6GB RAM Preto Lacrado R$ 1240",
    "kingkong 256GB 12GB RAM Branco Lacrado R$ 1750",
    "kingkong 256GB 12GB RAM Preto Lacrado R$ 1750",
    "kingkong 256GB 16GB RAM Preto Lacrado R$ 1800",
    "kingkong es5 128GB 12GB RAM Laranja Lacrado R$ 1250",
    "kingkong es5 128GB 12GB RAM Amarelo Lacrado R$ 1250",
    "kingkong es5 128GB 12GB RAM Grafite Lacrado R$ 1250",
    "kingkong power 5 128GB 16GB RAM Preto Lacrado R$ 1350",
    "kingkong x pro 256GB 12GB RAM Preto Lacrado R$ 1950",
    "nothing phone 1 256GB 8GB RAM Preto Lacrado R$ 1200"
    ].join('\n');
    const jaTem=Object.values(estado.lojas||{}).some(e=>/mcsp/i.test(e.store||''));
    if(!jaTem){
      estado.lojas['96170233277']={ store:'MCSP', contact:'96170233277', text:MCSP_TEXTO, at:Date.now(), grupo:'' };
      salvarEstado();
      console.log('  🔧 MCSP manual adicionada (106 registros, lista de 10/12)');
    }
    try{ fs.writeFileSync(MARCA_MCSP,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ migração MCSP manual falhou:', err.message); }
// ------------------------------------------------------

// ---------- ALI = JNB (lista das 11:11 de 10/12/2026, juntada à JNB a pedido do Walter) ----------
// O Ali postou 40 iPhones lacrados às 11:11 e o bot contou como loja separada
// (20 lojas), mas o Ali é da JNB (confirmado pelo Walter em 10/12/2026).
// A entrada da JNB foi criada manual (sem grupo), então a regra "mesmo grupo =
// uma loja" não achou a JNB quando o Ali postou no grupo dela. Esta migração
// mescla o texto do Ali na JNB, apaga a entrada separada e grava o grupo da
// JNB (o grupo de onde o Ali postou), para as próximas listas dele caírem
// direto na JNB sem duplicar.
try{
  const MARCA_ALI=path.join(__dirname,'.fix-ali-jnb-20261210');
  if(!fs.existsSync(MARCA_ALI)){
    const chavesAli=Object.keys(estado.lojas||{}).filter(k=>String((estado.lojas[k]||{}).store||'').trim().toLowerCase()==='ali');
    const jnb=estado.lojas['5511965555554'];
    if(chavesAli.length && jnb){
      for(const k of chavesAli){
        const ali=estado.lojas[k];
        if(ali && ali.text){
          jnb.text=mesclarListas(jnb.text, ali.text, jnb.store, jnb.contact||'');
          if(!jnb.grupo && ali.grupo) jnb.grupo=ali.grupo;
        }
        delete estado.lojas[k];
      }
      salvarEstado();
      console.log('  🔧 Ali (JNB) mesclado na JNB (40 iPhones lacrados, lista das 11:11)');
    }
    try{ fs.writeFileSync(MARCA_ALI,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ migração Ali/JNB falhou:', err.message); }
// ------------------------------------------------------

// ---------- MCSP IPHONE 17 256GB (3 preços das ~11:59 de 10/12/2026, adicionados à mão) ----------
// A mcsp mandou "17 256" com 3 cores/preços e o bot não capturou. Na época
// achamos que era o pareceLista (sem a palavra "iPhone"), mas a causa real,
// achada em 11/12/2026, era o nome do grupo dela (ver migração MCSP 11/12).
// Os 3 preços foram adicionados manualmente ao Supabase/GitHub;
// esta migração garante que o bot não os apague na próxima publicação.
try{
  const MARCA_M17=path.join(__dirname,'.fix-mcsp-17-256-20261210');
  if(!fs.existsSync(MARCA_M17)){
    const NOVAS=[
    "iphone 17 256GB Branco Lacrado R$ 5400",
    "iphone 17 256GB Lavanda Lacrado R$ 5350",
    "iphone 17 256GB Preto Lacrado R$ 5350"
    ];
    for(const k of Object.keys(estado.lojas||{})){
      const e=estado.lojas[k];
      if(e && /mcsp/i.test(e.store||'')){
        const faltam=NOVAS.filter(l=>!e.text.includes(l));
        if(faltam.length){
          e.text=e.text.replace(/\n+$/,'')+'\n'+faltam.join('\n');
          console.log('  🔧 MCSP iPhone 17 256GB adicionado ('+faltam.length+' ofertas, lista das ~11:59)');
        }
      }
    }
    salvarEstado();
    try{ fs.writeFileSync(MARCA_M17,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ migração MCSP 17 256GB falhou:', err.message); }
// ------------------------------------------------------

// ---------- MCSP 11/12/2026 (lista das 09:53, adicionada à mão) ----------
// CAUSA ACHADA (11/12/2026): a mcsp posta no grupo "Avisos da Lista De
// Transmissão 5" e o handler ignorava qualquer grupo com "lista de
// transmissão" no nome (proteção do grupo destino, que tem esse nome).
// O nome do grupo dela contém o nome do destino, então TODA mensagem dela
// era descartada em silêncio — dias 07, 09, 10 e 11/12, qualquer formato.
// Correção no handler: a proteção por nome virou nome EXATO (o destino já
// é barrado pelo JID). Esta migração coloca a lista de hoje (09:53) no
// estado e o bot publica ao subir. Chave = número oficial 96170233277 e
// grupo gravado, pra próxima postagem dela mesclar na mesma entrada.
// Fora daqui: Ray-Ban Meta e Powerbeats (parser grudou no modelo anterior),
// teclado Microsoft Surface (fora do escopo) e acessórios.
try{
  const MARCA_MCSP11=path.join(__dirname,'.fix-mcsp-20261211');
  if(!fs.existsSync(MARCA_MCSP11)){
    if(hoje()==='2026-12-11'){
      const MCSP_TEXTO=[
    "iphone 18 pro max 256GB Bordô Lacrado R$ 8800",
    "iphone 18 pro max 256GB Glacial Lacrado R$ 8600",
    "iphone 18 pro max 256GB Prateado Lacrado R$ 8700",
    "iphone duo 256GB Branco-estrela Lacrado R$ 14100",
    "iphone duo 256GB Céu Noturno Lacrado R$ 13950",
    "iphone 17 pro max 512GB Laranja-cósmico Lacrado R$ 8200",
    "iphone 17 pro max 512GB Azul-intenso Lacrado R$ 8500",
    "iphone 17 pro max 256GB Laranja-cósmico Lacrado R$ 7350",
    "iphone 17 256GB Branco Lacrado R$ 5400",
    "iphone 17 256GB Lavanda Lacrado R$ 5350",
    "iphone 17 256GB Preto Lacrado R$ 5350",
    "iphone 16 pro max 256GB Titânio Branco CPO R$ 6500",
    "iphone 16 pro max 256GB Titânio Preto CPO R$ 6500",
    "iphone 15 128GB Rosa Lacrado R$ 3700",
    "iphone 15 256GB Rosa Lacrado R$ 4150",
    "iphone 15 pro 128GB Titânio Preto CPO R$ 4750",
    "iphone 15 pro 128GB Titânio Branco CPO R$ 4750",
    "iphone 15 pro 256GB Titânio Preto CPO R$ 5000",
    "iphone 15 pro 256GB Titânio Branco CPO R$ 5000",
    "iphone 13 128GB Preto CPO R$ 2890",
    "galaxy watch 8 Lacrado R$ 1200",
    "iphone 12 128GB Preto Seminovo R$ 1300",
    "iphone 12 128GB Azul Seminovo R$ 1300",
    "iphone 12 pro 256GB Dourado Seminovo R$ 1690",
    "iphone 12 pro 256GB Azul Seminovo R$ 1690",
    "iphone 12 pro 256GB Preto Seminovo R$ 1690",
    "iphone 12 pro 256GB Branco Seminovo R$ 1690",
    "iphone 12 pro max 128GB Azul Seminovo R$ 1880",
    "iphone 12 pro max 128GB Preto Seminovo R$ 1880",
    "iphone 12 pro max 256GB Azul Seminovo R$ 2200",
    "iphone 12 pro max 256GB Preto Seminovo R$ 2200",
    "iphone 13 128GB Preto Seminovo R$ 1550",
    "iphone 13 128GB Vermelho Seminovo R$ 1550",
    "iphone 13 128GB Azul Seminovo R$ 1550",
    "iphone 13 128GB Verde Seminovo R$ 1550",
    "iphone 13 pro 128GB Preto Seminovo R$ 2200",
    "iphone 13 pro 128GB Azul Seminovo R$ 2200",
    "iphone 13 pro 128GB Verde Seminovo R$ 2200",
    "iphone 13 pro 256GB Azul Seminovo R$ 2300",
    "iphone 13 pro 256GB Preto Seminovo R$ 2300",
    "iphone 13 pro max 128GB Azul Seminovo R$ 2490",
    "iphone 13 pro max 128GB Dourado Seminovo R$ 2490",
    "iphone 13 pro max 128GB Preto Seminovo R$ 2490",
    "iphone 13 pro max 128GB Verde Seminovo R$ 2490",
    "iphone 13 pro max 256GB Azul Seminovo R$ 2650",
    "iphone 13 pro max 256GB Preto Seminovo R$ 2650",
    "iphone 13 pro max 256GB Verde Seminovo R$ 2650",
    "iphone 13 pro max 512GB Verde Seminovo R$ 2750",
    "iphone 13 pro max 512GB Azul Seminovo R$ 2750",
    "iphone 13 pro max 512GB Preto Seminovo R$ 2750",
    "iphone 13 pro max 512GB Dourado Seminovo R$ 2750",
    "iphone 14 128GB Preto Seminovo R$ 1730",
    "iphone 14 128GB Amarelo Seminovo R$ 1730",
    "iphone 14 128GB Azul Seminovo R$ 1730",
    "iphone 14 128GB Vermelho Seminovo R$ 1730",
    "iphone 14 128GB Branco Seminovo R$ 1750",
    "iphone 14 128GB Seminovo R$ 1800",
    "iphone 14 128GB Branco As-is R$ 1800",
    "iphone 14 plus 128GB Roxo Seminovo R$ 1890",
    "iphone 14 plus 128GB Azul Seminovo R$ 1890",
    "iphone 14 plus 128GB Preto Seminovo R$ 1890",
    "iphone 14 plus 128GB Vermelho Seminovo R$ 1890",
    "iphone 14 plus 128GB Amarelo Seminovo R$ 1890",
    "iphone 14 pro 128GB Roxo Seminovo R$ 2450",
    "iphone 14 pro 128GB Preto Seminovo R$ 2450",
    "iphone 14 pro 256GB Dourado Seminovo R$ 2600",
    "iphone 14 pro 256GB Preto Seminovo R$ 2600",
    "iphone 14 pro 256GB Roxo Seminovo R$ 2600",
    "iphone 14 pro 256GB Branco Seminovo R$ 2600",
    "iphone 14 pro 512GB Preto Seminovo R$ 2700",
    "iphone 14 pro 512GB Branco Seminovo R$ 2700",
    "iphone 14 pro 512GB Dourado Seminovo R$ 2700",
    "iphone 14 pro 512GB Roxo Seminovo R$ 2700",
    "iphone 14 pro max 128GB Preto Seminovo R$ 2850",
    "iphone 14 pro max 128GB Roxo Seminovo R$ 2850",
    "iphone 15 128GB Preto Seminovo R$ 2450",
    "iphone 15 128GB Amarelo Seminovo R$ 2450",
    "iphone 15 128GB Verde Seminovo R$ 2450",
    "iphone 15 128GB Preto As-is R$ 2950",
    "iphone 15 plus 128GB Preto Seminovo R$ 2700",
    "iphone 15 pro 128GB Titânio Azul Seminovo R$ 3050",
    "iphone 15 pro 128GB Titânio Preto Seminovo R$ 3050",
    "iphone 15 pro 256GB Titânio Azul Seminovo R$ 3250",
    "iphone 15 pro 256GB Titânio Preto Seminovo R$ 3250",
    "iphone 15 pro max 256GB Titânio Azul Seminovo R$ 3650",
    "iphone 15 pro max 256GB Titânio Preto Seminovo R$ 3650",
    "iphone 15 pro max 512GB Titânio Preto Seminovo R$ 3880",
    "iphone 16 pro 128GB Titânio Preto Seminovo R$ 3840",
    "iphone 16 pro max 256GB Titânio Deserto Seminovo R$ 4600",
    "iphone 17 pro 256GB Laranja-cósmico Seminovo R$ 6200",
    "iphone 17 pro 256GB Laranja-cósmico As-is R$ 6200",
    "kingkong mini 4 128GB 6GB RAM Preto Lacrado R$ 1090",
    "kingkong es 128GB 6GB RAM Preto Lacrado R$ 920",
    "kingkong es pro 64GB 6GB RAM Preto Lacrado R$ 799",
    "kingkong dura 128GB 8GB RAM Preto Lacrado R$ 1250",
    "kingkong dura 128GB 8GB RAM Verde Lacrado R$ 1250",
    "kingkong e1 128GB 6GB RAM Preto Lacrado R$ 920",
    "kingkong es3 256GB 6GB RAM Preto Lacrado R$ 1240",
    "kingkong 256GB 12GB RAM Preto Lacrado R$ 1750",
    "kingkong 256GB 16GB RAM Preto Lacrado R$ 1800",
    "kingkong es5 128GB 12GB RAM Laranja Lacrado R$ 1250",
    "kingkong es5 128GB 12GB RAM Amarelo Lacrado R$ 1250",
    "kingkong es5 128GB 12GB RAM Grafite Lacrado R$ 1250",
    "kingkong power 5 128GB 16GB RAM Preto Lacrado R$ 1350",
    "kingkong x pro 256GB 12GB RAM Preto Lacrado R$ 1950",
    "nothing phone 1 256GB 8GB RAM Preto Lacrado R$ 1200",
    "cubot note 60 128GB 6GB RAM Preto Lacrado R$ 800",
    "cubot a50 128GB 6GB RAM Azul Lacrado R$ 870",
    "cubot a50 128GB 6GB RAM Bordô Lacrado R$ 870",
    "cubot a50 128GB 6GB RAM Preto Lacrado R$ 870",
    "cubot a50 128GB 6GB RAM Laranja Lacrado R$ 870",
    "cubot p90 256GB 12GB RAM Preto Lacrado R$ 1050",
    "cubot max 5 256GB 12GB RAM Preto Lacrado R$ 1650",
    "cubot x100 256GB 8GB RAM Preto Lacrado R$ 1240"
      ].join('\n');
      const jaTem=Object.values(estado.lojas||{}).some(e=>/mcsp/i.test(e.store||''));
      if(!jaTem){
        estado.lojas['96170233277']={ store:'MCSP', contact:'96170233277', text:MCSP_TEXTO, at:Date.now(), grupo:'120363430171195357@g.us' };
        salvarEstado();
        console.log('  🔧 MCSP manual adicionada ('+MCSP_TEXTO.split('\n').length+' ofertas, lista das 09:53)');
      }
    }
    try{ fs.writeFileSync(MARCA_MCSP11,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ migração MCSP 11/12 falhou:', err.message); }
// ------------------------------------------------------

// ---------- HOTWAV R$128 (11/12/2026, TOP ELETRÔNICOS) ----------
// Dois Hotwav entraram com preço R$ 128 = o número do armazenamento (128GB)
// lido como preço. A validação só exigia R$300 de iphone/ipad/macbook/watch;
// celular de outra marca passava com piso de acessório (R$20). Corrigido em
// listas.js + site: celular/tablet (com armazenamento) mínimo R$300 qualquer
// marca. Esta migração tira as 2 linhas ruins do texto já guardado.
try{
  const MARCA_HW=path.join(__dirname,'.fix-hotwav-128-20261211');
  if(!fs.existsSync(MARCA_HW)){
    let tirou=0;
    for(const k of Object.keys(estado.lojas||{})){
      const e=estado.lojas[k];
      if(!e || !e.text) continue;
      const linhas=e.text.split('\n');
      const boas=linhas.filter(l=>!/^hotwav .*R\$ 128$/.test(l.trim()));
      if(boas.length!==linhas.length){ tirou+=linhas.length-boas.length; e.text=boas.join('\n'); }
    }
    if(tirou){ salvarEstado(); console.log('  🔧 Hotwav R$128 removido ('+tirou+' linhas)'); }
    try{ fs.writeFileSync(MARCA_HW,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ migração Hotwav falhou:', err.message); }
// ------------------------------------------------------

// ---------- GÊMEO SEM VARIANTE × E-SIM (18/12/2026, Prata Cell) ----------
// A seção americana dos seminovos da Prata Cell entrou duas vezes no texto
// guardado: uma "Lacrado" sem variante (parser, sem a seção) e outra
// "Seminovo E-Sim" (IA), mesmo produto/cor/preço — 41 gêmeos. O mesmo padrão
// duplicou ofertas (mesma condição) na EMILIO, PRO LINK, ALPHA, ALXP e MCSP.
// Corrigido na origem (listas.js/ia.js/site/instruções da IA); esta migração
// tira os gêmeos sem variante do texto já guardado, mantendo o com variante.
try{
  const MARCA_GEMEO=path.join(__dirname,'.fix-gemeo-variante-20261218');
  if(!fs.existsSync(MARCA_GEMEO)){
    let tirou=0;
    const reLinha=/^(.+?)\s+(Lacrado|Seminovo|CPO|As-is|Réplica|Swap)\s+R\$\s*(\d+)$/;
    const semVariante=(base)=>base.replace(/(^|\s)(E-Sim|HN|LL\/A|J\/P)(?=\s|$)/g,' ').replace(/\s+/g,' ').trim();
    for(const k of Object.keys(estado.lojas||{})){
      const e=estado.lojas[k];
      if(!e || !e.text) continue;
      const linhas=e.text.split('\n');
      const infos=linhas.map(l=>{
        const m=l.trim().match(reLinha);
        if(!m) return null;
        const base=semVariante(m[1].trim());
        return { base, cond:m[2], preco:m[3], temVariante:base!==m[1].trim() };
      });
      const boas=linhas.filter((l,i)=>{
        const info=infos[i];
        if(!info || info.temVariante) return true;
        const gemeo=infos.some((o,j)=>j!==i && o && o.temVariante && o.base===info.base && o.preco===info.preco &&
          (o.cond===info.cond || (info.cond==='Lacrado' && o.cond!=='Lacrado')));
        return !gemeo;
      });
      if(boas.length!==linhas.length){ tirou+=linhas.length-boas.length; e.text=boas.join('\n'); }
    }
    if(tirou){ salvarEstado(); console.log('  🔧 Gêmeos sem variante removidos ('+tirou+' linhas)'); }
    try{ fs.writeFileSync(MARCA_GEMEO,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ migração gêmeo variante falhou:', err.message); }
// ------------------------------------------------------

// ---------- iPHONE 14/14 PLUS NÃO É LACRADO (22/12/2026, MCSP) ----------
// Walter: "iPhones 14 do buscador não é lacrado". A MCSP tinha iPhone 14
// 128GB "Lacrado" R$ 1.730 (5 cores) e 14 Plus "Lacrado" R$ 1.890 no texto
// guardado, mais baratos que os seminovos. Corrigido na origem
// (listas.js/site/instruções da IA); esta migração troca a condição no
// texto já guardado de qualquer loja, sem mexer em preço.
try{
  const MARCA_IP14=path.join(__dirname,'.fix-iphone14-seminovo-20261222');
  if(!fs.existsSync(MARCA_IP14)){
    let trocou=0;
    const reIp14=/^(iphone 14(?: plus)? \d+(?:GB|TB)(?: (?:E-Sim|HN|LL\/A|J\/P))? .*?) Lacrado (R\$ \d+)$/i;
    for(const k of Object.keys(estado.lojas||{})){
      const e=estado.lojas[k];
      if(!e || !e.text) continue;
      const linhas=e.text.split('\n').map(l=>{
        const m=l.trim().match(reIp14);
        if(!m) return l;
        trocou++;
        return m[1]+' Seminovo '+m[2];
      });
      e.text=linhas.join('\n');
    }
    if(trocou){ salvarEstado(); console.log('  🔧 iPhone 14/14 Plus Lacrado -> Seminovo ('+trocou+' linhas)'); }
    try{ fs.writeFileSync(MARCA_IP14,'ok'); }catch{}
  }
}catch(err){ console.log('  ⚠️ migração iPhone 14 falhou:', err.message); }
// ------------------------------------------------------

// ---------- APELIDOS DE LOJA (apelidos.json) ----------
// "Loja NNNN" que é a mesma loja de outra com nome (ex.: Loja 0742 = HM COMPANY,
// que posta do mesmo grupo com outro número). O bot NÃO apaga a lista dela e NÃO
// junta os textos — só passa a mostrar o nome certo no site e nas listas.
// Formato: { "LOJA 0742": "HM COMPANY" } — a chave é o nome que aparece hoje.
// Pra ligar outra duplicada, adiciona uma linha aqui e reinicia o bot.
// (Roda DEPOIS de aplicarContatos de propósito: a 0742 continua sem telefone
// próprio, senão o bot confundiria a lista dela com a da HM.)
let APELIDOS = {};
try { APELIDOS = JSON.parse(fs.readFileSync(path.join(__dirname, 'apelidos.json'), 'utf8')); } catch {}
function apelido(nome){
  const n = normContato(nome);
  for (const [k, v] of Object.entries(APELIDOS)){
    if (normContato(k) === n) return String(v||'').trim();
  }
  return '';
}
// renomeia as lojas que já estão no estado.json (sem apagar a lista delas)
function aplicarApelidos(){ for (const k in estado.lojas){ const e = estado.lojas[k]; const a = apelido(e.store); if (a) e.store = a; } }
aplicarApelidos(); salvarEstado();
// ------------------------------------------------------

function pareceLista(t){
  // Preço pode vir sem "R$" (ex.: JNB escreve "🖤1350" — cor + número pelado).
  // Conta também número solto de 4–5 dígitos como marcador de preço.
  const precos=(t.match(/R\$|💰|💸|💲|\d{3,}\s*\$|\$\s*\d{3,}|(?<![\d.,\/])\d{4,5}(?![\d.,])/g)||[]).length;
  if(precos<2) return false;   // formato HM usa 1 preço por modelo (cores herdam) — poucos marcadores
  // ignora promo/afiliado (links de marketplace, cupom, anúncio)
  if(/meli\.la|mercado\s*livre|mercadolivre|amzn\.|amazon\.|shopee|magalu|magazine\s*você|\bcupom\b|an[uú]ncio|use o cupom|frete gr[aá]tis|link na bio|afiliad/i.test(t)) return false;
  // precisa ter preço de APARELHO de verdade (>= R$300) — descarta anúncio de película/acessório (R$12, R$20)
  const nums=[...t.matchAll(/(?:R\$|💰|💸|💵|💲)\s*[:：]?\s*\*?\s*(\d[\d.,]*)|(\d[\d.,]*)\s*\*?\s*(?:💸|💵|💲|💰|R\$)|(?<![\d.,\/])(\d{4,5})(?![\d.,])/g)]
    .map(mm=>{ let s=(mm[1]||mm[2]||mm[3]||'').replace(/[^\d.,]/g,'').replace(/[.,]\d{2}$/,'').replace(/[.,]/g,''); return parseInt(s,10)||0; });
  if(!nums.some(n=>n>=300 && n<=60000)) return false;
  // tem que ser claramente uma lista de CELULAR, TABLET, APPLE ou RELÓGIO
  // (escopo do Walter, 10/12/2026). Relógio não tem GB nem "pro/plus", então
  // uma lista só de relógio (ex.: Garmin) precisa passar só pela marca.
  const marca=/\b(iphone|redmi|poco|realme|galaxy|samsung|xiaomi|hotwav|motorola|macbook|ipad|airpods|apple\s*watch|garmin|watch|rel[oó]gio|kingkong|cubot|cpo|swap|lacrad|seminovo)\b/i.test(t);
  const ehRelogio=/\b(garmin|apple\s*watch|watch|rel[oó]gio)\b/i.test(t);
  const armaz=(t.match(/\b(32|64|128|256|512)\s*gb\b|\b1\s*tb\b/gi)||[]).length;
  const promax=(t.match(/pro\s*max|\bpro\b|\bplus\b/gi)||[]).length;
  if(precos>=4) return marca || armaz>=3 || promax>=2;
  return marca && (armaz>=1 || promax>=1 || ehRelogio);   // poucos preços: exige marca E capacidade/pro — salvo relógio, que não tem GB
}
// Rede de segurança da IA (regra do Walter, 10/12/2026): quando o pareceLista
// descarta uma mensagem, a IA ainda tem chance de resgatá-la. Só aciona quando
// a mensagem tem cara de lista (3+ preços válidos + marca/produto) — conversa
// solta continua sendo ignorada em silêncio, sem gastar chamada de IA.
function pareceListaSuspeita(t){
  const nums=[...t.matchAll(/(?:R\$|💰|💸|💵|💲)\s*[:：]?\s*\*?\s*(\d[\d.,]*)|(\d[\d.,]*)\s*\*?\s*(?:💸|💵|💲|💰|R\$)|(?<![\d.,\/])(\d{4,5})(?![\d.,])/g)]
    .map(mm=>{ let s=(mm[1]||mm[2]||mm[3]||'').replace(/[^\d.,]/g,'').replace(/[.,]\d{2}$/,'').replace(/[.,]/g,''); return parseInt(s,10)||0; })
    .filter(n=>n>=300 && n<=60000);
  if(nums.length<3) return false;
  return /\b(iphone|ipad|macbook|airpods|apple\s*watch|garmin|watch|rel[oó]gio|xiaomi|redmi|samsung|galaxy|motorola|poco|realme)\b/i.test(t);
}
function textoDaMensagem(m){ const msg=m.message||{};
  return msg.conversation || msg.extendedTextMessage?.text || msg.imageMessage?.caption || msg.videoMessage?.caption || ''; }
function soDigitos(s){ return (s||'').replace(/\D/g,''); }

// --- telefone válido (BR OU estrangeiro). Aceita 8–13 dígitos; o LID (14+) é rejeitado. ---
function ehFoneValido(d){ d=soDigitos(d); return d.length>=8 && d.length<=13; }

// --- normaliza telefone: o WhatsApp às vezes devolve o número do Líbano com um 0
// a mais no fim (ex.: 961789067300 em vez de 96178906730). Número libanês tem 11
// dígitos (961 + 8); 12 dígitos começando com 961 e terminando em 0 é esse erro —
// tira o 0 final. Só dispara nesse padrão, então não mexe em número válido.
function normalizarFone(d){
  d=soDigitos(d);
  if(d.length===12 && d.startsWith('961') && d.endsWith('0')) d=d.slice(0,11);
  // Paraguai (595): celular tem 9 digitos apos o DDI = 12 no total. O bot
  // derivou 13 digitos com 0 extra no fim (5959942947010) — tira o 0.
  // (H3 Store, numero oficial 595994294701, confirmado pelo Walter 10/12/2026.)
  if(d.length===13 && d.startsWith('595') && d.endsWith('0')) d=d.slice(0,12);
  return d;
}

// --- duplicata de loja: o mesmo fornecedor pode chegar 2x, uma vez com o número
// e outra com o LID (código interno do WhatsApp, sem nome), ou com o texto idêntico.
// Mesma loja = mesmo telefone, ou texto idêntico. Guarda uma vez só, com o nome
// real (não o "Loja 1234") e o telefone, pra não duplicar no site e nas listas.
function mesmoNome(a,b){ return String(a||'').trim().toLowerCase()===String(b||'').trim().toLowerCase(); }
function ehFallbackLoja(s){ return /^loja \d{4}$/i.test(String(s||'').trim()); }
function chaveDaLoja(senderRaw, tel, texto, nome){
  const telD=tel?soDigitos(tel):'';
  for(const [k,v] of Object.entries(estado.lojas)){
    if(telD && v.contact && soDigitos(v.contact)===telD){
      if(v.text===texto || mesmoNome(v.store,nome) || ehFallbackLoja(v.store) || ehFallbackLoja(nome)) return k;
    }
  }
  for(const [k,v] of Object.entries(estado.lojas)){ if(v.text===texto) return k; }
  return telD || senderRaw;
}
// --- nome de loja conhecida: está no contatos.json (chave) ou é um nome
// canônico de apelido (valor do apelidos.json). Usado pela trava de segurança
// do chavePorGrupo: só bloqueia a junção quando os dois lados são lojas
// conhecidas e diferentes.
function ehLojaConhecida(nome){
  const n=normContato(nome);
  if(!n) return false;
  for(const k of Object.keys(CONTATOS)){ if(normContato(k)===n) return true; }
  for(const v of Object.values(APELIDOS)){ if(normContato(v)===n) return true; }
  return false;
}
// --- MESMO GRUPO = UMA LOJA SÓ (regra do Walter, 09/12/2026) ---
// Se duas pessoas postam lista no mesmo grupo do WhatsApp, é a mesma loja —
// não duplica. Devolve a chave da entrada que já tem esse grupo (campo `grupo`,
// o JID do grupo), ou null. Trava de segurança: se o grupo já tem uma loja
// conhecida e a lista que chegou é de OUTRA loja conhecida (nome canônico
// diferente), NÃO junta — são duas lojas diferentes dividindo o mesmo grupo.
// Nome de pessoa (não conhecido) ou "Loja NNNN" não trava: nesse caso o grupo
// manda, como o Walter pediu.
function chavePorGrupo(grupoJid, nomeCanon){
  if(!grupoJid) return null;
  for(const [k,v] of Object.entries(estado.lojas)){
    if(!v || v.grupo!==grupoJid) continue;
    if(v.store && nomeCanon && !ehFallbackLoja(v.store) && !ehFallbackLoja(nomeCanon)
       && !mesmoNome(v.store, nomeCanon) && ehLojaConhecida(v.store) && ehLojaConhecida(nomeCanon)) continue;
    return k;
  }
  return null;
}
function dedupLojasMap(lojas){
  const out={};
  for(const [k,v] of Object.entries(lojas||{})){
    if(!v || typeof v!=='object') continue;
    const telD=soDigitos(v.contact||'');
    let alvo=null;
    for(const [k2,v2] of Object.entries(out)){
      if(telD && v2.contact && soDigitos(v2.contact)===telD && (v2.text===v.text || mesmoNome(v2.store,v.store) || ehFallbackLoja(v2.store) || ehFallbackLoja(v.store))) { alvo=k2; break; }
    }
    if(!alvo){ for(const [k2,v2] of Object.entries(out)){ if(v2.text===v.text){ alvo=k2; break; } } }
    // Mesmo grupo = uma loja só (regra do Walter, 09/12/2026): duas entradas com
    // o mesmo grupo são a mesma loja (dois remetentes). Só junta quando os nomes
    // concordam (ou um é "Loja NNNN"); nomes diferentes e conhecidos são lojas
    // diferentes no mesmo grupo e ficam separadas.
    if(!alvo){ for(const [k2,v2] of Object.entries(out)){
      if(v.grupo && v2.grupo===v.grupo && (mesmoNome(v2.store,v.store) || ehFallbackLoja(v2.store) || ehFallbackLoja(v.store))) { alvo=k2; break; }
    } }
    if(alvo){
      const a=out[alvo];
      if(ehFallbackLoja(a.store) && !ehFallbackLoja(v.store)) a.store=v.store;
      if(!a.contact && v.contact) a.contact=v.contact;
      if(!a.grupo && v.grupo) a.grupo=v.grupo;
      // Mesma loja em 2 entradas (ex.: ALXP e Loja 4508, mesmo telefone): junta as
      // listas em vez de trocar uma pela outra — senão os produtos da lista mais
      // velha somem. mesclarListas preserva os produtos antigos e atualiza preços.
      try{
        const vNova=(v.at||0)>=(a.at||0);
        a.text=mesclarListas(vNova?a.text:v.text, vNova?v.text:a.text, a.store, a.contact||v.contact||'');
      }catch{ if((v.at||0)>(a.at||0)){ a.text=v.text; } }
      a.at=Math.max(a.at||0, v.at||0);
    } else out[k]={...v};
  }
  return out;
}

// O WhatsApp identifica quem posta por "LID" (id interno), não pelo número.
// Aqui a gente só aceita números que vieram de uma fonte de TELEFONE de verdade (@s.whatsapp.net),
// então o LID nunca entra — e o número já vem completo com DDI (55 do Brasil, 961 do Líbano, etc.).
async function resolverNumeroReal(sock, m, grupoJid){
  const part = m.key?.participant || m.participant || '';
  const fones = [];
  const addFone = v => { const s=''+(v||''); if(s.includes('@lid')) return;     // nunca aceita LID
    const d=normalizarFone((s.includes('@')?s.split('@')[0]:s)); if(d) fones.push(d); };
  const souPhoneJid = v => { const s=''+(v||''); return s && (s.includes('@s.whatsapp.net') || !s.includes('@')); };
  if(part.includes('@s.whatsapp.net')) addFone(part);        // já veio como telefone
  if(souPhoneJid(m.key?.participantPn)) addFone(m.key.participantPn);
  if(souPhoneJid(m.participantPn)) addFone(m.participantPn);
  if(part.includes('@lid')){
    try{ const lm=sock.signalRepository?.lidMapping;         // mapeia LID -> telefone real
      if(lm?.getPNForLID){ const pn=await lm.getPNForLID(part); if(souPhoneJid(pn)) addFone(pn); } }catch{}
    try{ const meta=await sock.groupMetadata(grupoJid);       // procura o remetente no grupo
      const alvo=soDigitos(part.split('@')[0]);
      for(const p of (meta?.participants||[])){
        const ids=[p.id,p.lid].map(x=>soDigitos((x||'').split('@')[0]));
        if(ids.includes(alvo) && souPhoneJid(p.id)) addFone(p.id); // p.id é o telefone; p.jid não existe no Baileys 7
      }
    }catch{}
  }
  for(const c of fones){ if(ehFoneValido(c)) return c; }     // número completo, do jeito que o WhatsApp tem (com DDI)
  return '';
}

function montarBanco(){
  const lojas=Object.values(estado.lojas);
  const contacts={}; const partes=[];
  const agora=new Date();
  const dd=String(agora.getDate()).padStart(2,'0')+'/'+String(agora.getMonth()+1).padStart(2,'0');
  const hhmm=agora.toTimeString().slice(0,5);
  // lojas = NOMES distintos com oferta (o mesmo que o painel "Contatos das lojas" mostra).
  // Antes contava entradas: Loja 0742 e HM COMPANY contavam 2, mas no painel são 1 só
  // (a 0742 virou "HM COMPANY" pelo apelidos.json). Hasan e adm 7516 não contam:
  // os textos deles não viram oferta nenhuma.
  let lojasComOferta=0;
  const nomesComOferta=new Set();
  for(const l of lojas){
    if(l.contact && ehFoneValido(l.contact)) contacts[(l.store||'LOJA').toUpperCase()]='+'+soDigitos(l.contact); // só telefone real (BR ou estrangeiro) vai pro site
    partes.push(`[${dd}, ${hhmm}] ${l.store}:\n${l.text}`);
    try{ if(parseLoja(l.text, l.store, l.contact).length>0){ lojasComOferta++; nomesComOferta.add(l.store||'LOJA'); } }catch{}
  }
  // Validação: registros errados já foram descartados pelo parser; os problemas
  // vão pro dados.json pra Joia ver e corrigir (o Walter não precisa revisar).
  const problemas=pegarProblemasValidacao();
  if(problemas.length) console.log(`  ⚠️ validação: ${problemas.length} registro(s) descartado(s): ${problemas.join(' | ')}`);
  return { updatedAt:new Date().toISOString(), combinedText:partes.join('\n\n\n'), contacts, lojas:nomesComOferta.size, problemas };
}

// ---------- publicar no GitHub ----------
let shaAtual=null, dirty=false, ultimoEnvio=0, enviando=false;
let sockGlobal=null, grupoDestinoJid=null, avisoGrupoJaDado=false;
// restaura da última sessão: sem isso, todo reinício republicava as listas idênticas
let ultLista1=estado.ultimasListas?.lista1||null, ultLista2=estado.ultimasListas?.lista2||null;
let ultOutros1=estado.ultimasListas?.outros1||null, ultOutros2=estado.ultimasListas?.outros2||null;

// ---------- alertas de mudança de preço ----------
// Quando chega uma lista nova e o MENOR preço de um modelo+cor muda, o bot avisa no
// mesmo grupo das listas, com 2 mensagens: 1) alerta interno (com loja + telefone) e
// 2) oferta pronta p/ postar pro cliente (mesmo esquema da Lista 2: +margem, sem loja).
// As mudanças de 3 min são juntadas numa só mensagem, pra não virar spam.
// Os alertas só começam DEPOIS da primeira lista do dia (11:00): a lista das 11:00 é o
// preço de referência do dia; se o menor preço mudar depois disso, vira promoção e o
// Walter posta a oferta. Antes das 11:00 as listas só formam a base, sem alertar.
let ultimosPrecos=(estado.ultimosPrecos&&estado.ultimosPrecos.length)?new Map(estado.ultimosPrecos.map(e=>[e.titulo,e])):new Map(menoresPrecos(estado.lojas).map(e=>[e.titulo,e])); // base restaurada (reinício não perde alerta); sem base salva, base inicial sem alerta p/ o que já estava aí
let alertasPendentes=(estado.alertasPendentes&&estado.alertasPendentes.length)?new Map(estado.alertasPendentes.map(e=>[e.titulo,e])):new Map(); // titulo -> mudança (restaurado)
function salvarAlertasEstado(){ estado.ultimosPrecos=[...ultimosPrecos.values()]; estado.alertasPendentes=[...alertasPendentes.values()]; salvarEstado(); }
let timerAlertas=null;
const ESPERA_ALERTA_MS=3*60*1000;
function diffPrecos(antes, depois){
  const mud=[];
  for(const d of depois.values()){
    const a=antes.get(d.titulo);
    if(!a){ if(antes.size>0) mud.push({...d, tipo:'novo', precoAnt:null}); }
    else if(a.preco!==d.preco) mud.push({...d, tipo:d.preco<a.preco?'caiu':'subiu', precoAnt:a.preco});
  }
  return mud;
}
function minutos(hhmm){ const p=String(hhmm||'11:00').split(':'); return (+p[0])*60+(+p[1]); }
function checarMudancaPreco(){
  try{
    const depois=new Map(menoresPrecos(estado.lojas).map(e=>[e.titulo,e]));
    const mud=diffPrecos(ultimosPrecos, depois);
    ultimosPrecos=depois; // a base sempre atualiza, mesmo antes das 11:00
    salvarAlertasEstado(); // persiste a base (reinício não a perde)
    const agora=new Date();
    const depoisDaPrimeira=agora.getHours()*60+agora.getMinutes()>=minutos(HORARIOS_LISTAS[0]);
    if(!mud.length) return;
    if(!depoisDaPrimeira){ console.log(`  (preço mudou antes da primeira lista do dia — sem alerta: ${mud.map(m=>m.titulo).join(', ')})`); return; }
    for(const m of mud) alertasPendentes.set(m.titulo, m);
    salvarAlertasEstado(); // persiste os pendentes (reinício nos 3 min não os perde)
    console.log(`  ⚠️ preço mudou: ${mud.map(m=>m.titulo+' '+m.tipo).join(', ')}`); agendarAlertas();
  }catch(e){ console.log('  aviso ao checar mudança de preço:', e.message); }
}
function agendarAlertas(){
  if(timerAlertas) return;
  timerAlertas=setTimeout(()=>{ timerAlertas=null; enviarAlertas(); }, ESPERA_ALERTA_MS);
}
async function enviarAlertas(){
  if(!alertasPendentes.size || !PUBLICAR_LISTAS || !sockGlobal) return;
  const mud=[...alertasPendentes.values()]; alertasPendentes.clear(); salvarAlertasEstado();
  const jid=await encontrarGrupoDestino(sockGlobal);
  if(!jid){ console.log('  ⚠️ alerta de preço não enviado: grupo destino não encontrado.'); return; }
  const agora=new Date();
  const data=agora.toLocaleDateString('pt-BR');
  const hora=agora.toTimeString().slice(0,5);
  // a1: interno (não muda) — mostra caiu/subiu/novo com loja e telefone
  let a1=`⚠️ ALERTA DE PREÇO\n🗓️ ${data} — ${hora}\n`;
  for(const m of mud){
    const seta=m.tipo==='caiu'?'📉':m.tipo==='subiu'?'📈':'🆕';
    const precos=m.tipo==='novo'?brl(m.preco):`${brl(m.precoAnt)} → ${brl(m.preco)}`;
    const fone=formatarFone(m.contact);
    a1+=`\n${seta} ${m.titulo} — ${precos} — ${m.loja}${fone?(' '+fone):''}`;
  }
  // Cliente: preço que CAIU ou é NOVO vira OFERTA (promoção de verdade).
  // Preço que SUBIU NÃO vira oferta — vira ALTERAÇÃO DE PREÇO.
  const ofertas=mud.filter(m=>m.tipo!=='subiu');
  const subidas=mud.filter(m=>m.tipo==='subiu');
  let a2='';
  if(ofertas.length){
    a2=`📱 OFERTA!\n🗓️ ${data} — ${hora}\n`;
    for(const m of ofertas) a2+=`\n• ${m.titulo} — ${brl(m.preco+MARGEM_VENDA)}`;
    a2+=`\n\nConsulte a disponibilidade antes de fechar.`;
  }
  let a3='';
  if(subidas.length){
    a3=`📈 ALTERAÇÃO DE PREÇO\n🗓️ ${data} — ${hora}\n`;
    for(const m of subidas) a3+=`\n• ${m.titulo} — ${brl(m.precoAnt+MARGEM_VENDA)} → ${brl(m.preco+MARGEM_VENDA)}`;
    a3+=`\n\nConsulte a disponibilidade antes de fechar.`;
  }
  try{
    ocupado=true;
    await sockGlobal.sendMessage(jid, {text:a1});
    await new Promise(r=>setTimeout(r, 1500));
    if(a2){ await sockGlobal.sendMessage(jid, {text:a2}); await new Promise(r=>setTimeout(r, 1500)); }
    if(a3){ await sockGlobal.sendMessage(jid, {text:a3}); }
    console.log(`  ⚠️ ${mud.length} alerta(s) de preço enviado(s): ${mud.map(m=>m.titulo).join(', ')}`);
  }catch(e){ console.log('  ❌ erro ao enviar alerta de preço:', e.message); }
  finally{ ocupado=false; }
}
function zerarAlertas(){ // dia novo / reset das 23:00: a base recomeça, sem alertar o que já estava
  ultimosPrecos=new Map(); alertasPendentes.clear(); salvarAlertasEstado();
  if(timerAlertas){ clearTimeout(timerAlertas); timerAlertas=null; }
}
function normNome(s){ return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim(); }
async function encontrarGrupoDestino(sock){
  if(grupoDestinoJid) return grupoDestinoJid;
  try{
    const grupos=await sock.groupFetchAllParticipating();
    const alvo=normNome(GRUPO_DESTINO_NOME);
    const achados=[];
    for(const [jid,g] of Object.entries(grupos||{})){
      if(normNome(g.subject).includes(alvo)) achados.push({jid, subject:g.subject, n:(g.participants||[]).length});
    }
    // diagnóstico: mostra TODOS os grupos com esse nome, pra descobrir se mandou pro grupo errado
    for(const a of achados) console.log(`  🔍 grupo parecido: "${a.subject}" (${a.n} pessoas) — ${a.jid}`);
    if(!achados.length) console.log(`  🔍 nenhum grupo com "${GRUPO_DESTINO_NOME}" entre os ${Object.keys(grupos||{}).length} grupos do bot.`);
    const exato=achados.find(a=>normNome(a.subject)===alvo);
    const escolhido=exato || achados[0];
    if(escolhido){ grupoDestinoJid=escolhido.jid;
      console.log(`  🎯 grupo destino escolhido: "${escolhido.subject}" — ${escolhido.jid}`);
      return escolhido.jid; }
  }catch(e){ console.log('  aviso ao procurar o grupo destino:', e.message); }
  return null;
}
// Publica as listas no grupo destino, SÓ quando os menores preços mudaram.
// iPhone (Lista 1 + Lista 2) e iPad/MacBook/Apple Watch (interna + cliente) são
// independentes: cada par só é enviado quando o seu conteúdo mudou.
async function tentarPublicarListas(){
  if(!PUBLICAR_LISTAS || !sockGlobal) return 'sem-conexao';
  const res=gerarListas(estado.lojas, MARGEM_VENDA);
  const resOutros=gerarListasOutros(estado.lojas, MARGEM_VENDA);
  if(!res && !resOutros) return 'sem-lista'; // ainda não há iPhone/iPad/MacBook/Watch lacrado nas listas
  const mudouIphone = res && (res.lista1!==ultLista1 || res.lista2!==ultLista2);
  const mudouOutros = resOutros && (resOutros.lista1!==ultOutros1 || resOutros.lista2!==ultOutros2);
  if(!mudouIphone && !mudouOutros) return 'sem-mudanca'; // sem mudança: não spamma o grupo
  const jid=await encontrarGrupoDestino(sockGlobal);
  if(!jid){
    if(!avisoGrupoJaDado){ avisoGrupoJaDado=true;
      console.log(`  ⚠️ grupo "${GRUPO_DESTINO_NOME}" não encontrado — coloque o número do bot dentro dele e reinicie o bot.`); }
    return 'sem-grupo';
  }
  try{
    ocupado=true;
    if(mudouIphone){
      console.log(`  📤 enviando as 2 listas de iPhone para ${jid} ...`);
      const m1=await sockGlobal.sendMessage(jid, {text: res.lista1});
      console.log(`  📤 lista 1 enviada, id: ${m1?.key?.id||'?'}`);
      await new Promise(r=>setTimeout(r, 1500));
      const m2=await sockGlobal.sendMessage(jid, {text: res.lista2});
      console.log(`  📤 lista 2 enviada, id: ${m2?.key?.id||'?'}`);
      ultLista1=res.lista1; ultLista2=res.lista2;
      console.log(`  📤 2 listas de iPhone publicadas no grupo "${GRUPO_DESTINO_NOME}" (${res.modelos} modelos).`);
    }
    if(mudouOutros){
      console.log(`  📤 enviando as 2 listas de iPad/MacBook/Watch para ${jid} ...`);
      const m3=await sockGlobal.sendMessage(jid, {text: resOutros.lista1});
      console.log(`  📤 lista outros 1 enviada, id: ${m3?.key?.id||'?'}`);
      await new Promise(r=>setTimeout(r, 1500));
      const m4=await sockGlobal.sendMessage(jid, {text: resOutros.lista2});
      console.log(`  📤 lista outros 2 enviada, id: ${m4?.key?.id||'?'}`);
      ultOutros1=resOutros.lista1; ultOutros2=resOutros.lista2;
      console.log(`  📤 2 listas de iPad/MacBook/Watch publicadas no grupo "${GRUPO_DESTINO_NOME}" (${resOutros.modelos} modelos).`);
    }
    estado.ultimasListas={lista1:ultLista1, lista2:ultLista2, outros1:ultOutros1, outros2:ultOutros2}; salvarEstado(); // lembra no estado.json
    return 'publicado';
  }catch(e){ console.log('  ❌ erro ao publicar as listas no grupo:', e.message); return 'erro'; }
  finally{ ocupado=false; }
}
// Agendador: publica às 11:00, 12:00 e 15:00 (horário do PC), só se os preços mudaram.
// Se o grupo não for achado ou o WhatsApp estiver fora nesse minuto, tenta de novo
// no próximo ciclo de 30s, até o minuto passar — e tenta de novo no próximo horário.
let ultimoHorarioListas=null;
setInterval(async ()=>{
  const agora=new Date();
  const hhmm=String(agora.getHours()).padStart(2,'0')+':'+String(agora.getMinutes()).padStart(2,'0');
  if(!HORARIOS_LISTAS.includes(hhmm)) return;
  const chave=hoje()+' '+hhmm;
  if(ultimoHorarioListas===chave) return;
  const r=await tentarPublicarListas().catch(()=> 'erro');
  if(r==='publicado' || r==='sem-mudanca' || r==='sem-lista') ultimoHorarioListas=chave;
  else console.log(`  ⏰ ${hhmm} — listas não publicadas (${r}); tento de novo em 30s.`);
}, 30000);
dirty=true; // ao subir, publica o estado atual (limpa listas de dias anteriores se for um novo dia)
const headers=()=>({ 'Authorization':'Bearer '+CFG.github_token, 'Accept':'application/vnd.github+json',
  'User-Agent':'buscador-bot', 'X-GitHub-Api-Version':'2022-11-28' });

async function pegarSha(){
  try{ const r=await fetch(`${API}?ref=${BRANCH}`,{headers:headers()});
    if(r.status===200){ const j=await r.json(); shaAtual=j.sha; }
    else if(r.status===404){ shaAtual=null; }
    else { console.log('aviso ao ler GitHub:', r.status, (await r.text()).slice(0,120)); }
  }catch(e){ console.log('aviso de rede ao ler GitHub:', e.message); }
}
async function publicarSupabase(db){
  if(!SUPABASE_KEY){
    if(!avisoSupabaseJaDado){ avisoSupabaseJaDado=true;
      console.log('  ⚠️ Supabase não configurado (supabase_service_key no config.json) — preços só no GitHub por enquanto.'); }
    return;
  }
  try{
    const r=await fetch(`${SUPABASE_URL}/rest/v1/buscador_dados`,{
      method:'POST',
      headers:{ 'apikey':SUPABASE_KEY, 'Authorization':'Bearer '+SUPABASE_KEY,
        'Content-Type':'application/json', 'Prefer':'resolution=merge-duplicates,return=representation' },
      body:JSON.stringify([{id:1, data:db, updated_at:new Date().toISOString()}]),
      signal: AbortSignal.timeout(15000),
    });
    if(r.ok) console.log(`  ✅ dados publicados no Supabase (${db.lojas} lojas).`);
    else console.log('  ❌ Supabase recusou:', r.status, (await r.text()).slice(0,160));
  }catch(e){ console.log('  ❌ erro ao publicar no Supabase:', e.message); }
}
async function publicar(){
  if(enviando) return; enviando=true;
  try{
    const db=montarBanco();
    await publicarSupabase(db); // Supabase (site com login) — independente do GitHub; erro aqui não quebra nada
    const content=Buffer.from(JSON.stringify(db),'utf8').toString('base64');
    if(shaAtual===null) await pegarSha(); // tenta descobrir se já existe
    const body={ message:`atualiza lista ${new Date().toLocaleString('pt-BR')}`, content, branch:BRANCH };
    if(shaAtual) body.sha=shaAtual;
    const r=await fetch(API,{method:'PUT',headers:headers(),body:JSON.stringify(body)});
    if(r.ok){ const j=await r.json(); shaAtual=j.content?.sha||null; ultimoEnvio=Date.now(); dirty=false;
      console.log(`  ✅ dados.json publicado no GitHub (${db.lojas} lojas, ${Object.keys(db.contacts).length} com telefone). Aparece no site em ~1-2 min.`);
    } else {
      const txt=await r.text();
      if(r.status===409){ shaAtual=null; console.log('  conflito de versão, vou reler o sha e tentar no próximo ciclo'); }
      else console.log('  ❌ GitHub recusou:', r.status, txt.slice(0,160));
    }
  }catch(e){ console.log('  ❌ erro ao publicar:', e.message); }
  finally{ enviando=false; }
}
// ---------- ATUALIZAÇÃO AUTOMÁTICA (a Joia atualiza sem o Walter trocar arquivo) ----------
// A Joia sobe os arquivos novos no GitHub (pasta bot/ do repo) e o bot baixa sozinho:
// compara o conteúdo, valida (JSON tem que ser válido, JS tem que passar no node --check),
// grava por cima e reinicia (o INICIAR.bat sobe ele de novo em 10s).
// O site (index.html) NÃO passa por aqui — a Joia sobe direto no GitHub Pages.
// Não reinicia no meio de um envio de lista/alerta: marca como pendente e reinicia
// quando ficar livre. Se o download falhar, mantém os arquivos atuais e tenta depois.
const ARQUIVOS_AUTO=['bot.js','listas.js','contatos.json','apelidos.json','ia.js','instrucoes-ia-bot.md'];
const URL_AUTO=(f)=>`https://raw.githubusercontent.com/${CFG.github_owner}/${CFG.github_repo}/${BRANCH}/bot/${f}`;
let ocupado=false; // enviando lista/alerta agora
let atualizacaoPendente=false;
function nodeCheck(caminho){
  return new Promise((res)=>{ execFile(process.execPath, ['--check', caminho], {timeout:15000}, (err)=>res(!err)); });
}
async function verificarAtualizacao(){
  if(atualizacaoPendente) return; // já tem atualização esperando reinício
  let mudou=[];
  for(const nome of ARQUIVOS_AUTO){
    let remoto;
    try{
      const r=await fetch(URL_AUTO(nome), {signal: AbortSignal.timeout(15000)});
      if(!r.ok) continue; // arquivo ainda não está no GitHub: mantém o atual
      remoto=await r.text();
    }catch{ continue; } // sem rede: mantém o atual, tenta no próximo ciclo
    let local='';
    try{ local=fs.readFileSync(path.join(__dirname, nome), 'utf8'); }catch{}
    if(remoto===local) continue;
    let ok=false;
    try{
      if(nome.endsWith('.json')){ JSON.parse(remoto); ok=true; }
      else if(nome.endsWith('.js')){
        const tmp=path.join(__dirname, '.tmp-check-'+nome);
        fs.writeFileSync(tmp, remoto);
        ok=await nodeCheck(tmp);
        try{ fs.unlinkSync(tmp); }catch{}
      } else ok=true;
    }catch{ ok=false; }
    if(!ok){ console.log(`  ⚠️ atualização de ${nome} ignorada: arquivo inválido.`); continue; }
    fs.writeFileSync(path.join(__dirname, nome), remoto);
    mudou.push(nome);
  }
  if(!mudou.length) return;
  console.log(`  🔄 arquivos atualizados: ${mudou.join(', ')} — reiniciando...`);
  atualizacaoPendente=true;
  if(!ocupado){ console.log('  🔄 reiniciando agora.'); process.exit(0); }
  // se estiver enviando lista/alerta, o reinício acontece quando ficar livre (intervalo de 30s abaixo)
}
setInterval(()=>{ verificarAtualizacao().catch(()=>{}); }, 10*60*1000);
setTimeout(()=>{ verificarAtualizacao().catch(()=>{}); }, 60*1000); // checa 1 min após subir
// a cada 30s: se houve mudança e já passou o intervalo mínimo, publica
setInterval(()=>{ if(atualizacaoPendente && !ocupado){ console.log('  🔄 reiniciando com os arquivos novos.'); process.exit(0); } if(dirty && Date.now()-ultimoEnvio>=MIN_INTERVALO_MS) publicar(); }, 30000);

// reset diário às 23:00 (horário local): zera o buscador e só repovoa no dia seguinte
// o dia do último reset fica salvo no estado.json — senão, reiniciar durante as 23h zerava tudo de novo
let ultimoReset=estado.ultimoReset||null;
setInterval(()=>{
  const now=new Date();
  if(now.getHours()===23 && ultimoReset!==hoje()){
    ultimoReset=hoje();
    estado={dia:hoje(),lojas:{},ultimasListas:estado.ultimasListas||null,ultimoReset:hoje()}; salvarEstado(); zerarAlertas(); // o reset zera as listas das lojas, NÃO o registro do que já foi enviado
    dirty=true; publicar();
    console.log('🧹 23:00 — buscador zerado. Aguardando as listas de amanhã.');
  }
}, 60000);

// ---------- reconexão com backoff ----------
// Se a reconexão falhar, tenta de novo com espera crescente (5s → 15s → 30s → 60s → 5 min)
// e nunca engole o erro em silêncio. Sem isso, uma falha matava o bot sem ninguém perceber.
const ATRASOS_RECONEXAO_MS=[5000,15000,30000,60000,300000];
let tentativasReconexao=0, timerReconexao=null, reconectando=false;
function agendarReconexao(motivo){
  if(timerReconexao || reconectando) return; // já há uma tentativa agendada ou em andamento
  const atraso=ATRASOS_RECONEXAO_MS[Math.min(tentativasReconexao, ATRASOS_RECONEXAO_MS.length-1)];
  tentativasReconexao++;
  console.log(`… tentando reconectar em ${Math.round(atraso/1000)}s (tentativa ${tentativasReconexao})${motivo?(' — '+motivo):''}`);
  timerReconexao=setTimeout(()=>{
    timerReconexao=null; reconectando=true;
    main().catch(e=>{ console.error('❌ falha ao reconectar:', e); agendarReconexao(e?.message); })
      .finally(()=>{ reconectando=false; });
  }, atraso);
}

// ---------- WhatsApp ----------
async function main(){
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({ version, auth: state, logger: pino({ level:'silent' }), printQRInTerminal:false,
    syncFullHistory:false, markOnlineOnConnect:false, shouldSyncHistoryMessage:()=>false });
  sock.ev.on('creds.update', saveCreds);
  sockGlobal=sock;

  // Pareamento por código (mais tolerante que o QR, que expira em ~20-30s).
  // O código só é pedido quando o socket já conectou e o WhatsApp enviou o QR
  // (sinal de que está pronto para parear). Pedir antes disso derruba a conexão.
  let codigoPareamentoPedido=false;

  const nomeGrupo={};
  async function grupoNome(jid){ if(nomeGrupo[jid]) return nomeGrupo[jid];
    try{ const meta=await sock.groupMetadata(jid); nomeGrupo[jid]=meta.subject; return meta.subject; }catch{ return ''; } }

  sock.ev.on('connection.update',(u)=>{
    const { connection, lastDisconnect, qr } = u;
    if(qr){
      if(!codigoPareamentoPedido && !state.creds.registered && CFG.numero_pareamento){
        codigoPareamentoPedido=true;
        sock.requestPairingCode(String(CFG.numero_pareamento).replace(/\D/g,''))
          .then(code=>{ console.log('\n🔑 CÓDIGO DE PAREAMENTO — digite no WhatsApp do número dedicado → Aparelhos conectados → Conectar com número de telefone:\n'+code+'\n'); })
          .catch(e=>{ console.log('aviso ao pedir código de pareamento:', e.message); });
      } else {
        console.log('\n📲 WhatsApp do número dedicado → Aparelhos conectados → Conectar um aparelho → escaneie:\n'); qrcode.generate(qr,{small:true});
      }
    }
    if(connection==='open'){ tentativasReconexao=0; console.log('✅ WhatsApp conectado. Escutando as listas…\n'); pegarSha(); if(alertasPendentes.size){ console.log(`  ↩️ ${alertasPendentes.size} alerta(s) pendente(s) restaurado(s) após reinício`); agendarAlertas(); } checarMudancaPreco(); }
    if(connection==='close'){
      const code=lastDisconnect?.error?.output?.statusCode;
      if(code===DisconnectReason.loggedOut){ console.log('❌ Sessão encerrada. Apague a pasta "auth" e rode de novo.'); process.exit(1); }
      if(lastDisconnect?.error) console.error('… conexão caiu:', lastDisconnect.error);
      sockGlobal=null; // o socket morreu: o agendador passa a responder 'sem-conexao' até reconectar
      agendarReconexao(lastDisconnect?.error?.message);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type })=>{
    if(type!=='notify') return;   // só mensagens novas; ignora o histórico antigo
    for(const m of messages){
      if(m.key?.fromMe) continue;   // as listas que o próprio bot publica não viram "lista de loja"
      const jid=m.key?.remoteJid||'';
      if(!jid.endsWith('@g.us')) continue;
      if(grupoDestinoJid && jid===grupoDestinoJid) continue;   // grupo destino não é fonte
      const texto=textoDaMensagem(m);
      if(!texto) continue;
      // Rede de segurança da IA: se o pareceLista descartar, mas a mensagem tem
      // cara de lista (3+ preços + marca/produto), a IA confere antes de sumir.
      let suspeita=false;
      if(!pareceLista(texto)){
        if(!pareceListaSuspeita(texto)) continue;   // conversa solta: ignora em silêncio
        suspeita=true;
        console.log(`  🔍 pareceLista recusou, mas a IA vai conferir (suspeita de lista de "${nome||''}").`);
      }
      const gn=(await grupoNome(jid)).toLowerCase();
      // Grupo destino não é fonte — por nome EXATO (o JID já barra acima).
      // Era "contém": o grupo da mcsp, "Avisos da Lista De Transmissão 5",
      // contém o nome do destino ("lista de transmissão") e toda lista dela
      // era descartada em silêncio (07, 09, 10 e 11/12/2026). Nome exato resolve.
      if(normNome(gn)===normNome(GRUPO_DESTINO_NOME)) continue;
      if(GRUPOS_ALVO.length){
        if(!GRUPOS_ALVO.some(f=>gn.includes(f.toLowerCase()))) continue; }
      const senderJid=m.key?.participant||jid;
      const senderRaw=soDigitos(senderJid.split('@')[0]);   // chave estável por remetente (pode ser LID)
      const nome=(m.pushName||('Loja '+senderRaw.slice(-4))).trim();
      // NÚMERO OFICIAL: o de quem postou a lista (regra do Walter, 09/12/2026).
      // Primeiro o resolvedor (número que o WhatsApp entrega do remetente); só
      // quando ele não devolve nada usa o contatos.json como fallback. O
      // resolvedor já normaliza o número do Líbano (tira o 0 extra no fim).
      const tel=(await resolverNumeroReal(sock, m, jid)) || contatoPadrao(nome);
      if(estado.dia!==hoje()){ estado={dia:hoje(),lojas:{},ultimasListas:estado.ultimasListas||null,ultimoReset:null}; zerarAlertas(); }
      // MESMO GRUPO = UMA LOJA SÓ (regra do Walter, 09/12/2026): duas pessoas
      // postando no mesmo grupo são a mesma loja — mescla na entrada do grupo
      // mesmo que o remetente/telefone seja diferente. A dedup por telefone/
      // texto (chaveDaLoja) fica como fallback pras entradas antigas sem grupo.
      const nomeCanon=apelido(nome)||nome;
      const chave=chavePorGrupo(jid, nomeCanon) || chaveDaLoja(senderRaw, tel, texto, nome);
      const antigo=estado.lojas[chave];
      let nomeFinal=nome;
      if(antigo){ const af=ehFallbackLoja(antigo.store), nf=ehFallbackLoja(nome); nomeFinal=(af&&!nf)?nome:antigo.store; }
      const al=apelido(nomeFinal); if(al) nomeFinal=al; // "Loja 0742" vira "HM COMPANY" (mesma loja, outro número)
      // MESCLA (não substitui): a lista nova atualiza os preços e soma os produtos
      // novos, mas os produtos da lista antiga que não aparecem na nova CONTINUAM.
      // Nada some — regra do Walter (09/12/2026).
      // Número que já existe NÃO muda sozinho: só o Walter muda (regra 09/12/2026).
      // O número do postador só vira o oficial quando a loja ainda não tem número.
      const contatoFinal=antigo?.contact || (tel?('+'+tel):'');
      const textoMesclado=antigo ? mesclarListas(antigo.text, texto, nomeFinal, contatoFinal) : texto;
      // IA (Lite) confere TODA lista nova: compara com o parser e corrige
      // preço/condição quando discordam, e soma o que o parser perdeu.
      // Não reinicia no meio da chamada (ocupado=true) e nunca quebra
      // o fluxo: se a IA falhar, o bot segue só com o parser.
      let textoFinal=textoMesclado;
      if(GEMINI_KEY && INSTRUCOES_IA){
        ocupado=true;
        try{ textoFinal=await tentarReforcoIA(texto, textoMesclado, nomeFinal, contatoFinal, INSTRUCOES_IA, GEMINI_KEY); }
        catch(e){ console.log('  ⚠️ reforço de IA falhou:', e.message); }
        finally{ ocupado=false; }
      }
      // Se veio pela rede de segurança (pareceLista recusou), só guarda se virou
      // registro de verdade (parser ou IA achou produto). Senão, descarta.
      if(suspeita){
        let nRec=0;
        try{ nRec=parseLoja(textoFinal, nomeFinal, contatoFinal).length; }catch{}
        if(!nRec){ console.log('  ↩️ IA conferiu e não era lista — descartado.'); continue; }
      }
      estado.lojas[chave]={ store:nomeFinal, contact: contatoFinal, text:textoFinal, at:Date.now(), grupo: jid };
      salvarEstado(); dirty=true; checarMudancaPreco();
      console.log(`📥 lista de "${nome}" ${tel?('— '+tel):'— (sem número; botão fica oculto)'}`);
    }
  });
}
main().catch(e=>{ console.error('❌ falha ao iniciar o bot:', e); agendarReconexao(e?.message); });
