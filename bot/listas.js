// listas.js — gera as 2 listas de iPhones lacrados a partir das listas das lojas.
// Lista 1 (interna): menor preço de cada modelo + loja + telefone do fornecedor.
// Lista 2 (cardápio p/ cliente): menor preço de cada modelo POR COR, sem loja,
//   com +margem (padrão R$ 50) em todos os preços.
// O bot.js importa este arquivo e publica as 2 listas no grupo de destino.
// Não envia nada sozinho: só gera o texto. Quem envia é o bot.js.

const PRICE_PATS = [
  /(?:R\$|💸|💵|💲|💰)\s*[:：]?\s*\*?\s*(\d[\d.,]*)/gu,
  /(\d[\d.,]*)\s*\*?\s*(?:R\$|\$|💸|💵|💲|💰)(?!\s*[:：]?\s*\d)/gu,
  /(?<![A-Za-z])\$\s*(\d[\d.,]*)/gu,
  /(?<![\d.,\/A-Za-z💰💸💵💲$])(\d{4,5})(?![\d.,])(?!\s*(?:gb|tb|gigas?|mah|w|%|\/|mp|ghz|hz|mm|ml))/giu // sem moeda grudada antes: "💰41501)" já é lido pelo padrão 0 (4150 + qtd 1); sem isso o 41501 voltaria como 2º preço
];
function parsePrice(raw){
  let s=String(raw).replace(/[^\d.,]/g,'').replace(/[.,]+$/,'');
  if(!s) return null;
  const hasC=s.includes(','), hasD=s.includes('.');
  if(hasC && hasD){
    if(s.lastIndexOf(',')>s.lastIndexOf('.')) s=s.replace(/\./g,'').replace(',','.');
    else s=s.replace(/,/g,'');
  } else if(hasC){ const after=s.slice(s.lastIndexOf(',')+1);
    if(after.length===3) s=s.replace(/,/g,''); else s=s.replace(',','.');
  } else if(hasD){ const after=s.slice(s.lastIndexOf('.')+1);
    if(after.length===3) s=s.replace(/\./g,''); }
  const v=parseFloat(s); if(isNaN(v)||v<20||v>60000) return null; return v;   // piso 20 (não 80): acessório real custa R$35 (fonte) / R$60 (cabo) — o piso de 80 só fazia sentido quando só havia aparelho. A validação já aceita R$20+ pra acessório.
}
// Preço de um match de PRICE_PATS: a loja escreve a quantidade "(1)"/"(2)" depois do
// preço, mas às vezes some o "(": "💰41501)" = R$ 4.150 + 1 un., "💰14.5501)" = R$ 14.550 + 1 un.
// Sem isso o preço some (14.5501 vira 14,55 < 80 e some, e a cor herda o preço da cor anterior)
// ou vira absurdo (41501) e a oferta é descartada. Só vale pra moeda ANTES do número
// (padrões 0 e 2) e dígito final 1 ou 2 — as quantidades que aparecem nas listas.
function precoDoMatch(m, line, pi){
  if((pi===0||pi===2) && line[m.index+m[0].length]===')' && /[12]$/.test(m[1]) && m[1].length>1){
    const v2=parsePrice(m[1].slice(0,-1));
    if(v2!=null) return v2;
  }
  return parsePrice(m[1]);
}
function extractPrices(line){
  const found=[], seen=new Set(), out=[];
  if(/atacado/i.test(line)&&/varejo/i.test(line)){ const a=line.match(/atacado[^0-9]*([\d.,]+)/i);
    if(a){ const v=parsePrice(a[1]); return v!=null?[v]:[]; } }
  for(let pi=0; pi<PRICE_PATS.length; pi++){ const pat=PRICE_PATS[pi]; pat.lastIndex=0; let m;
    while((m=pat.exec(line))){ const v=precoDoMatch(m, line, pi); if(v!=null) found.push([m.index,v]); } }
  found.sort((a,b)=>a[0]-b[0]);
  for(const [,v] of found){ if(!seen.has(v)){ seen.add(v); out.push(v);} }
  return out;
}
function firstPricePos(line){
  let best=null;
  for(let pi=0; pi<PRICE_PATS.length; pi++){ const pat=PRICE_PATS[pi]; pat.lastIndex=0; let m;
    while((m=pat.exec(line))){ if(precoDoMatch(m, line, pi)!=null) best=(best==null)?m.index:Math.min(best,m.index); } }
  return best;
}
// Translitera acentos ANTES de trocar não-alfanuméricos por espaço: "indonésia"
// vira "indonesia" (palavra inteira), "índigo" vira "indigo", "3ª" vira "3a".
// Sem isso o [^0-9a-z ] do cleanName quebra a palavra ("indon sia", "ndigo",
// "3 gera o"). Os regexes que usam [a-z] passam a casar a forma sem acento.
function clean(line){ return line.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/ª/g,'a').replace(/º/g,'o').replace(/[^0-9A-Za-zÀ-ÿ /+\-.]/gu,' '); }
const RAM_VALUES=[2,3,4,6,8,12,16,24,32,36,48,64];
const STORAGE_VALUES=[32,64,128,256,512,1024,2048];
function parseSpecs(text){
  let t=String(text).toLowerCase().replace(/1\s*tera/g,'1tb').replace(/\b([12])\s*t\b/g,'$1tb').replace(/\b(\d+)\s*gigas?\b/g,'$1gb');
  t=t.replace(/\b(16|32|64|128|256|512|1024)\s*g\b/g,'$1gb');
  // "8GB/512", "8GB/ 256" = RAM com GB / armazenamento sem GB
  let mg=t.match(/\b(\d{1,2})\s*gb\s*[\\/+]\s*(\d{2,4})\b/);
  if(mg && RAM_VALUES.includes(+mg[1]) && STORAGE_VALUES.includes(+mg[2])){
    return {storage:mg[2]+'GB', ram:mg[1]+'GB'};
  }
  let m=t.match(/\b(\d{1,2})\s*[\\/+]\s*(\d{2,4})\s*(gb|tb)?\b/);
  if(m && /[\\/+]/.test(m[0]) && RAM_VALUES.includes(+m[1]) && STORAGE_VALUES.includes(+m[2])){
    return {storage:(m[2]+(m[3]||'GB').toUpperCase()), ram:m[1]+'GB'};
  }
  let rm=t.match(/\b(\d{1,2})\s*(?:gb\s*)?ram\b/) || t.match(/\bram\s*(?:de\s*)?(\d{1,2})\s*(?:gb)?\b/);
  let ram=rm ? (rm[1]+'GB') : null;
  const gbs=[...t.matchAll(/(\d+)\s*(gb|tb)/g)].map(x=>({v:+x[1], u:x[2].toUpperCase()}));
  let storage=null;
  if(gbs.length){
    if(ram){
      const other=gbs.find(g=>g.v!==+ram.replace('GB',''));
      storage=other ? (other.v+other.u) : null;
    } else if(gbs.length>=2 && RAM_VALUES.includes(gbs[0].v) && !STORAGE_VALUES.includes(gbs[0].v) && STORAGE_VALUES.includes(gbs[1].v)){
      ram=gbs[0].v+'GB'; storage=gbs[1].v+gbs[1].u;
    } else if(gbs.length>=2){
      // "512GB ... 16GB" (MacBook): armazenamento primeiro, RAM depois.
      // Um valor só-RAM (8/12/16/24/32/36, que não é armazenamento) e um
      // só-armazenamento (128/256/512/1024/2048, que não é RAM) se distinguem
      // sozinhos, em qualquer ordem — cobre os dois sentidos.
      const soRam=gbs.find(g=>RAM_VALUES.includes(g.v) && !STORAGE_VALUES.includes(g.v));
      const soStor=gbs.find(g=>STORAGE_VALUES.includes(g.v) && !RAM_VALUES.includes(g.v));
      if(soRam && soStor){ ram=soRam.v+'GB'; storage=soStor.v+soStor.u; }
      else storage=gbs[0].v+gbs[0].u;
    } else {
      storage=gbs[0].v+gbs[0].u;
    }
  }
  if(!storage){
    const bare=t.match(/\b(32|64|128|256|512|1024)\b/);
    if(bare) storage=bare[1]+'GB';
  }
  return {storage, ram};
}
function parseSize(text){
  const t=String(text).toLowerCase();
  const m=t.match(/(\d+(?:[.,]\d+)?)\s*(?:''|"|\u2033|\u201d|\u201c|pol\.?|polegadas?|inch(?:es)?)(?![0-9a-z])/);
  if(m) return m[1].replace(',','.')+'"';
  if(/ipad/.test(t)){
    const w=t.match(/wi[-\s]?fi(?:\s*\+\s*cellular)?\s+(11|13)\s*$/);
    if(w) return w[1]+'"';
  }
  return null;
}
// Tela de laptop/tablet (13"+) ou RAM numa linha não é especificação de iPhone:
// iPhone não tem tela em polegadas nem RAM listada. Se o header atual é iPhone,
// essa linha é outro produto (MacBook/iPad) — não junta no header nem vira
// oferta de iPhone com ela (ex.: HYH "14\" 16GB Branco 8900" virava
// "iphone 15 128GB 14\" Branco R$ 8900", um MacBook Pro 14" lido como iPhone 15).
function temTelaOuRam(line){
  const sz=parseSize(line);
  if(sz){ const n=parseFloat(sz); if(n>=13) return true; }
  if(/\b\d{1,2}\s*ram\b/i.test(line)) return true;
  return false;
}
function ehIphoneHeader(h){ return h && /iphone/i.test(h.name||''); }
const COLORS=['night sky','nigh sky','nightsky','sky teal','space grey','space gray','spacegray','spacegrey','space black','spaceblack','jet black','jetblack','light gold','lightgold',
  'branco','preto','azul','verde','roxo','rosa','rose','pink','gold','dourado','silver','sulver','prata',
  'natural','bordo','burgundy','burgandy','vinho','glacial','glacier','desert','amarelo','laranja','lilas','lilás',
  'vermelho','star','lavender','lavanda','marrom','titanio','titânio','titanium','titan',
  'midnight','midnght','starlight','starliht','starlght','bronze','black','white','wihte','blue','green','teal','sage','ultramarine','sky','indigo','citrus','cítrus','citrico','citríco','clacier','cosmic','cósmico','cosmico','intenso','névoa','nevoa','sálvia','salvia','ultramarino','acinzentado','bordô','prateado','noturno','nuvem','céu','ceu','pálido','palido','titânio','titanio','deserto','estrela','blush','purple','orange','brown','violet','violeta','bege','beige',
  'cinza','grafite','skyblue','grey','gray','dark','light','claro','escuro','deep','matte','fosco','mate','teal','espacial','meia noite','bord','estelar','stealth'];
const NOISE=['grade a','grade ab','grade b','asis','assis','cpo','swap','lacrado','lacrados','seminovo','seminovos','vitrine','vitrin',
  'semi novo','semi novos','ll/a','ll a','relogio','relógio','global','indiano','americano','dubai','esim','anatel',
  'wi fi','wifi','a++','ab+','a+','b+','nao ativado','não ativado','as is','as-is','com chip','chip fisico',
  'chip físico','1 virtual','1chip','consulta','as cores','às cores','pra cima','com msg','com mensagem',
  'wi-fi','chip virtual','virtual','inch','polegada','polegadas','linha','apple','com','sem','numerico','numérico','touch id','para','caixa aberta','e','geração','geracao','garantia','anel inteligente','brushed','cancelamento de ruido','cancelamento de ruído','ruido','ruído'];
/* ---------- VARIANTES (HN / E-Sim / LL/A / J/P): são uma categoria, não um modelo ----------
   "iPhone 16 HN", "iPhone 16 E Sim Chip" e "iPhone 16" são o MESMO aparelho:
   a variante sai do nome, vira o campo `variant` da oferta e os grupos se fundem.
   "Ativado" não é variante: é condição Seminovo (lacrado não seria ativado). */
function parseVariant(text){
  const l=String(text||'').toLowerCase();
  const out=[];
  if(/\bhn\b/.test(l)) out.push('HN');
  if(/\be[-\s]?sim\b/.test(l) || /\bchip\s*f[ií]sico\b/.test(l) || /\bamericano/.test(l)) out.push('E-Sim');
  if(/\bll\s*\/\s*a\b/.test(l)) out.push('LL/A');
  if(/\bj\s*\/\s*p\b/.test(l)) out.push('J/P');
  return out.length ? out.join(' · ') : null;
}
function esc(s){ return s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'); }
function cleanName(text){
  let t=String(text).replace(/\b\d{2,3}\s*\+?\s*🔋/g,' ');   // "85+🔋" (JNB): bateria antes do emoji
  t=t.replace(/\bpor\s+max\b/gi,'pro max');   // "12 por max" (JNB): erro de digitação de "pro max"
  t=t.replace(/🔋\s*%?\s*\d{2,3}\s*%?/g,' ');
  t=t.replace(/🔋/g,' ');
  t=t.replace(/\b\d{2,3}\s*%/g,' ');
  t=t.replace(/%\s*\d{2,3}\b/g,' ');
  t=t.replace(/\b\d{2,3}\s*\/\s*\d{2,3}\s*%?/g,' ');
  let n=clean(t).toLowerCase();
  n=n.replace(/\s+/g,' '); // clean() vira emoji/*/etc em espaço — sem isso 'iphone   16' quebra o lookbehind do RAM
  n=n.replace(/\b\d+\s*cpu\b/g,' ').replace(/\bcpu\b/g,' ');
  // Código de modelo Apple (A3449, A3404) — só dentro de especificação entre
  // parênteses/barras ("(A3449/10C CPU/...)"). Fora disso é o modelo do
  // produto ("TECLADO A2520", "MOUSE A3204") e fica no nome.
  n=n.replace(/(?<=[\(\/])a\d{4}\b|\ba\d{4}(?=[\/\)])/g,' ');
  // GPU e "10C"/"6C" (nº de núcleos) — só quando seguido de CPU/GPU, barra,
  // fecha-parênteses ou fim (senão come modelo "15C": "redmi 15c" → "redmi").
  n=n.replace(/\bgpu\b/g,' ').replace(/\b\d{1,2}c(?=\s*(?:cpu|gpu|\/|\)|\s*$))/g,' ');
  // Polegadas coladas ("15inch", "13inch") — o removedor de tamanho só apaga o
  // número solto; o token inteiro sai aqui.
  n=n.replace(/\b\d+(?:[.,]\d+)?\s*(?:inch|polegadas?|pol\.?)\b/g,' ');
  // "1 pack" (unidade avulsa) — "4 pack" fica, como já é.
  n=n.replace(/\b1\s*pack\b/g,' ');
  // Duração ("1 hora", "2 horas") — especificação, não nome (ex.: "Fonte 20W (1 Hora)").
  n=n.replace(/\b\d+\s*horas?\b/g,' ');
  // "garantia 1 ano" / "garantia 2 anos" — informação de garantia, não do nome.
  n=n.replace(/\bgarantia\s+\d+\s*anos?\b/g,' ');
  // "com camera leica" — descrição de recurso (câmera Leica), não do modelo.
  n=n.replace(/\bcom\s+camera\s+leica\b/g,' ').replace(/\bcamera\s+leica\b/g,' ');
  // Voltagem ("220V", "110V", "BIVOLT") — especificação elétrica, não do modelo.
  n=n.replace(/\b\d{2,3}\s*v\b/g,' ').replace(/\bbivolt\b/g,' ');
  // Ordinal da geração ("3ª geração" → "3a geracao" depois da transliteração).
  // O "N" só some quando já está no nome ("airpods 3 3a geracao" → "airpods 3");
  // quando ele É o modelo ("ipad 11a geracao" → "ipad 11"), o número fica.
  n=n.replace(/\b(\d+)\s*a\s*geracao\b/g,(m0,num,off,str)=>new RegExp('\\b'+num+'\\b').test(str.slice(0,off))?' ':' '+num+' ');
  const _sz=parseSize(text);
  if(_sz) n=n.replace(new RegExp('\\b'+esc(_sz.replace('"',''))+'\\b'),' ');
  n=n.replace(/\b\d{1,2}\s*\/\s*\d{2,4}\s*gb?\b/g,' ');
  n=n.replace(/\b\d{1,2}\s*\/\s*\d{2,4}\b/g,' ');
  n=n.replace(/\b\d{1,2}\s*\+\s*\d{2,4}\s*gb?\b/g,' ');
  n=n.replace(/\b\d{1,2}\s*\+\s*\d{2,4}\b/g,' ');
  n=n.replace(/\b\d{1,2}\s*\\\s*\d{2,4}\s*gb?\b/g,' ');
  n=n.replace(/\b\d{1,2}\s*\\\s*\d{2,4}\b/g,' ');
  n=n.replace(/(?<!iphone\s)(?<!pad\s)\b(2|3|4|6|8|12|16|24|32|36|48|64)\s+(32|64|128|256|512|1024|2048)\s*gb?\b/g,' ');
  n=n.replace(/\d+\s*gb\s*ram/g,' ');
  n=n.replace(/\b\d{1,2}\s*ram\b/g,' ');
  n=n.replace(/\bram\s*\d{1,2}\s*gb?\b/g,' ');
  n=n.replace(/\bram\b/g,' ');
  n=n.replace(/1\s*tera|tera/g,' ');
  n=n.replace(/\b[12]\s*t\b/g,' '); // "1T"/"2T" solto é 1TB/2TB (ex.: "IPHONE DUO 1T") — sem isso o "1t" ficava no nome e o armazenamento vinha null
  // variantes: HN / E-Sim / LL/A / J/P e "ativado" (condição, não nome)
  n=n.replace(/\bhn\b/g,' ');
  n=n.replace(/\be[-\s]?sim(\s+chip)?\b/g,' ');
  n=n.replace(/\b1\s*chip\s*f[ií]sico\s*1\s*virtual\b/g,' ').replace(/\b1\s*chip\b/g,' ').replace(/\bchip\s*f[ií]sico\b/g,' ').replace(/\bf[ií]sico\b/g,' ').replace(/\bchip\s*virtual\b/g,' ').replace(/\b1\s*virtual\b/g,' ').replace(/\bchip\b/g,' ');
  n=n.replace(/\bll\s*\/\s*a\b/g,' ').replace(/\bj\s*\/\s*p\b/g,' ');
  n=n.replace(/\bativad[oa]\b/g,' ');
  n=n.replace(/\bn[aã]o\b/g,' '); // resto de "não ativado": sem isso o "ã" vira espaço no final e "não" vira "n o" no nome
  n=n.replace(/\b(1[1-8])\s+e\b(?!\s*\d+\s*(?:gb|tb)\b)/g,'$1e '); // "iphone 17 e" é o modelo 17e — gruda o "e" antes do NOISE tirar o "e" sozinho; mas "17 e 256gb" é "17 E 256GB" (o "e" é conjunção, não modelo)
  for(const w of NOISE) n=n.replace(new RegExp('\\b'+esc(w)+'\\b','g'),' ');
  for(const c of COLORS) n=n.replace(new RegExp('\\b'+esc(c)+'\\b','g'),' ');
  n=n.replace(/\b\d+\s*gb\b/g,' ').replace(/\b\d+\s*tb\b/g,' ');
  n=n.replace(/\b(16|32|64|128|256|512|1024)\s*g\b/g,' ');
  n=n.replace(/\b(32|64|128|256|512|1024)\b/g,' ');
  n=n.replace(/\bgb\b/g,' ').replace(/\btb\b/g,' ').replace(/\br\b/g,' ');
  n=n.replace(/[^0-9a-z ]/g,' ').replace(/\s+/g,' ').trim();
  for(let i=0;i<3;i++) n=n.replace(/\s+(ab|a|b|c)$/,'').trim();
  return n;
}
function canonicalName(name, brand){
  let n=' '+String(name||'').toLowerCase()+' ';
  // sufixo grudado no número ("17pm", "17pro", "18promax"): não há \b entre dígito e letra
  n=n.replace(/(1[1-8])\s*promax\b/g,'$1 pro max ');
  n=n.replace(/(1[1-8])\s*pmx?\b/g,'$1 pro max ');
  n=n.replace(/(1[1-8])\s*pro\b/g,'$1 pro ');
  n=n.replace(/\bpromax\b/g,' pro max ');
  n=n.replace(/\bpmx?\b/g,' pro max ');
  n=n.replace(/\bp\s*max\b/g,' pro max ');
  n=n.replace(/\bpro\s*max\b/g,' pro max ');
  n=n.replace(/\biphone 1 (\d)\b/g,' iphone 1$1 ');
  if(brand==='airpods'){
    n=n.replace(/\bair\s*pods?\b/g,' airpods ');
    n=n.replace(/\bairpods?\b/g,' airpods ');
    n=n.replace(/(\d)\s*g\b/g,'$1 ');
    n=n.replace(/\blinha\b/g,' ');
  }
  if(brand==='ipad'){
    if(/\bipad 11\b/.test(n)) return 'ipad 11 a16';
    if(/\bipad 10\b/.test(n)) return 'ipad 10 a14';
    if(/\bipad 9\b/.test(n)) return 'ipad 9 a13';
    n=n.replace(/\bgera\w*\b/g,' ').replace(/\bgeracao\b/g,' ').replace(/\bgeneration\b/g,' ');
  }
  n=n.replace(/\bwatch(\d{1,2})\b/g,' watch $1 ');
  if(brand==='macbook') n=n.replace(/\bmac\s*neo\b/g,' macbook neo ');
  if(brand==='airtag') n=n.replace(/\bair\s*tag\b/g,' airtag ');
  if(brand==='fonte') n=n.replace(/\bfontes\b/g,' fonte ');
  return n.replace(/\s+/g,' ').trim();
}
const IPHONE_HEAD=/^\s*(1[1-8])\s?(e\b|pro max|pro|plus|mini|pm|pmx)?/i;
const BRANDS=['iphone','ipad','macbook','airpods','apple watch','apple pencil','airtag',
  'redmi','poco','realme','honor','hotwav','xiaomi','galaxy','samsung','motorola','moto ','garmin',
  'kingkong','king kong','cubot','doogee','oukitel','ulefone','blackview','oscal','fossibot','nothing phone'];
/* ---------- RELÓGIO (Apple Watch) ----------
   "SERIE ULTRA 4 49MM", "SERIE S12 42MM", "Watch S10 46mm" — o nome vem como
   "SERIE ..." sem a palavra "watch", então o parseModel comum não casa.
   Série antes de "SE": "SERIE S12" casa o regex de "se" ("se" de "serie") e
   viraria "se" — por isso a série numerada é testada antes do SE. */
const WATCH_SIZE=/\b(38|40|41|42|43|44|45|46|49)\s?mm\b/;
function parseWatch(line){
  const low=String(line).toLowerCase();
  // Linha com "watch" já é tratada pelo parseModel comum, que preserva o nome
  // completo ("watch s10 46mm aluminium" vs "watch s10 46mm m l" são variantes
  // distintas — normalizar as duas pra "series 10 46mm" as fundiria num só).
  // O parseWatch só entra pra "SERIE ..." sem a palavra watch, que o comum perde.
  if(/\bwatch\b/.test(low)) return null;
  const hasSize = WATCH_SIZE.test(low) || /\b(38|40|41|42|43|44|45|46|49)\b/.test(low);
  const isWatch = /apple\s?watch|\bwatch\b/.test(low)
    || (/\bserie[s]?\b/.test(low) && hasSize)
    || (hasSize && /\bse\b|ultra|gps|pulseira|celular|milan|nike|hermes/.test(low));
  if(!isWatch) return null;
  const mm=(low.match(WATCH_SIZE)||low.match(/\b(38|40|41|42|43|44|45|46|49)\b/)||[])[1];
  let serie='';
  if(/ultra/.test(low)){ const u=low.match(/ultra\s*(\d)?/); serie='ultra'+(u&&u[1]?(' '+u[1]):''); }
  else { const sx=low.match(/serie[s]?\s*s?(\d{1,2})/)||low.match(/(?:^|\s)s(\d{1,2})\b/); if(sx&&sx[1]) serie='series '+sx[1]; }
  if(!serie && /\bse\b/.test(low)){ const x=low.match(/\bse\s*(\d)?\b/); serie='se'+(x&&x[1]?(' '+x[1]):''); }
  if(!serie && !mm) return null;
  const nm=('apple watch '+serie+(mm?(' '+mm+'mm'):'')).replace(/\s+/g,' ').trim();
  return {brand:'apple watch', name:nm, storage:null, ram:null, size:null, variant:null, wsize:mm?mm+'mm':null};
}
function parseModel(line){
  const w=parseWatch(line);
  if(w) return w;
  const low=line.toLowerCase(); let c=clean(line).trim(); let brand=null;
  // Aspirador/robô Xiaomi ("ASPIRADOR ROBOT VACUMM X10", "ROBO XIAOMI S40") —
  // FORA DO ESCOPO (regra do Walter, 10/12/2026): o registro vira marca 'robo'
  // só pra absorver essas linhas e não poluir o produto anterior; o filtro de
  // escopo em validarRegistros descarta o registro depois. O modelo (X10, S20
  // PLUS, H50 PRO, S40, H40...) é preservado no nome; voltagem (220V/110V/
  // BIVOLT) já sai no cleanName. Linhas sem "xiaomi" (ex.: "ASPIRADOR VACUMM
  // S20 BIVOLT") também valem: sem isso o modelo se perde e todos os preços
  // colapsam no primeiro cabeçalho.
  const mRobo=low.match(/\b(aspirador|robo)\b/);
  if(mRobo){
    const mMod=low.match(/\b([sxh]\d+)\s*(plus|pro|max)?\b/);
    if(mMod){
      const tipo=mRobo[1]==='robo'?'robo':'aspirador';
      const modelo=mMod[1]+(mMod[2]?' '+mMod[2]:'');
      return {brand:'robo',name:tipo+' '+modelo,storage:null,ram:null,size:null,variant:null};
    }
    return null; // título da seção ("ASPIRADORA XIAOMI", sem modelo) não é produto
  }
  if(/mac\s?book/.test(low)) brand='macbook';
  else if(/mac\s*neo/.test(low)) brand='macbook';
  else if(/mac\s*studio/.test(low)) brand='mac studio';
  else if(/mac\s*mini/.test(low)) brand='mac mini';
  else if(/\bpencil\b/.test(low)) brand='pencil';
  else if(/teclado|keyboard/.test(low)) brand='teclado';
  else if(/trackpad/.test(low)) brand='trackpad';
  else if(/magic\s*mouse|\bmouse\b/.test(low)) brand='mouse';
  else if(/air\s?pods?/.test(low)) brand='airpods';
  else if(/\bimac\b/.test(low)) brand='imac';
  else if(/\binstinct\b/.test(low)) brand='garmin';
  else if(/\bvivo ?active\b|\bvivoctive\b/.test(low)) brand='garmin';   // "VIVOCTIVE 5" (fornecedor escreve sem A) é Garmin, mesmo sem a palavra GARMIN na linha
  else if(/\bmi\s*band\b/.test(low)) brand='xiaomi';   // "Mi band 9 active" é Xiaomi, mesmo sem a palavra XIAOMI na linha
  else if(/\bwatch\s+[456]\b/.test(low) && !/series|ultra|\bse\b|apple/.test(low)) brand='xiaomi';   // "Watch 5 active" é Xiaomi Watch; Apple Watch vem como "Apple Watch"/"Series"/"Ultra"/"SE"
  else if(/\bwatch\s+(s\d+|series|ultra|se\b)/.test(low)) brand='apple watch';   // "Watch S10/S11/Series/Ultra/SE" sem a palavra Apple (ex.: linha mesclada "watch s10 46mm") é Apple Watch
  else if(/\bmi\s+\d/.test(low)) brand='xiaomi';   // "MI 15T PRO", "MI 17" são Xiaomi Mi (o "mi" sozinho não entra no BRANDS porque casaria "mini"/"prime"; "redmi" não casa porque não há fronteira antes do "mi")
  else { for(const b of BRANDS){ if(low.includes(b.trim())){ brand=b.trim().split(' ')[0]; break; } } }
  if(brand==null){ const m=c.match(IPHONE_HEAD);
    // "14\"" no início é tela (MacBook/iPad), não iPhone 14: o "14" é a medida
    // em polegadas, não o modelo. Não trata como iPhone quando o número é
    // seguido de marca de polegada (ex.: HYH "14\" 16GB RAM Prata 22100" virava
    // iPhone 14 porque o clean() apaga o " e sobra "14 ... GB").
    const comecaComTela=/^\s*\d{1,2}\s*(?:''|"|\u2033|\u201d|\u201c|pol\.?|polegadas?|inch)/i.test(line);
    if(m && !comecaComTela && /^\s*1[1-8](?![a-df-z])/i.test(c) && (low.includes('gb')||low.includes('tb')||low.includes('tera')||
       /\b(32|64|128|256|512|1024)\b/.test(c) || /^\s*1[1-8]\s+\d/.test(c))){ brand='iphone'; } }
  // Acessórios que só valem quando NENHUMA marca casou — senão "REDMI 15 4G
  // FONTE" viraria marca 'fonte' e "IPHONE ... DOURADO" viraria 'oura'
  // ("dourado" contém "oura"). Só chegam aqui linhas sem marca conhecida.
  if(brand==null){
    if(/\bfonte\b/.test(low)) brand='fonte';   // "Fonte Original Apple" (carregador) — acessório com preço próprio
    else if(/\bcabo\b/.test(low)) brand='cabo';     // "Cabo original" — acessório com preço próprio
    else if(/air\s*tag/.test(low)) brand='airtag';  // "AIR TAG 2 GERAÇÃO" (com espaço) — BRANDS só tem 'airtag'
    else if(/\boura\b|anel\s*inteligente/.test(low)) brand='oura';   // "ANEL INTELIGENTE OURA RING 5 TAM 9/10"
  }
  if(brand==null) return null;
  // Normalização de marca (uma só marca por família, pra não fragmentar o site):
  if(brand==='moto') brand='motorola'; // "Moto G06" = "Motorola G06"
  if(brand==='apple' && /\bwatch\b/.test(low)) brand='apple watch'; // "Watch S12" = "Apple Watch" (caso venha do BRANDS)
  let {storage, ram}=parseSpecs(line);
  if(!ram && storage && ['macbook','imac','ipad'].includes(brand)){
    const sv=parseInt(storage,10);
    if([8,12,16,24,32,36].includes(sv) && /GB$/i.test(storage)){ ram=storage; storage=null; }
  }
  const nameSrc=(brand==='iphone' && !low.includes('iphone'))?('iPhone '+line):line;
  let name=canonicalName(cleanName(nameSrc), brand);
  if(brand==='garmin' && name && !name.includes('garmin')) name='garmin '+name;
  if(brand==='xiaomi' && name && !name.includes('xiaomi')) name='xiaomi '+name;
  if(!name) return null;
  if(name.split(' ').length>5) return null;
  if(/\d{5,}/.test(name)) return null;   // número de telefone não é modelo (ex.: "iphone 11 98765")
  return {brand,name,storage,ram,size:parseSize(line),variant:parseVariant(line)};
}
function lineCond(line){
  const l=line.toLowerCase();
  if(/r[eé]plica/.test(l)) return 'Réplica';
  if(/\bcpo\b/.test(l)) return 'CPO';
  if(/semi\s?novo|seminovo|\bswap\b|usad[oa]s?|marca de uso|vitrin|avarias|com mensagem|caixa\s*aberta/.test(l)) return 'Seminovo';
  // "não ativado" NÃO força Lacrado: seminovo também pode nunca ter sido ativado (vitrine, garantia).
  // Sem seção, o padrão já é Lacrado; com seção Seminovo, a seção vence.
  if(/ativad[oa]/.test(l) && !/n[aã]o\s+ativad/.test(l)) return 'Seminovo';
  if(/\basis\b|\bassis\b|as[\s-]*is/.test(l)) return 'As-is';
  // Bateria (%, 🔋, 🪫) vence "lacrado": aparelho com saúde de bateria <100%
  // já foi usado, não é lacrado — mesmo que a linha/seção diga "lacrado".
  if(/🔋|🪫|bateria|\b\d{2,3}\s*%/.test(line)) return 'Seminovo';   // 🪫 (bateria fraca) é o emoji que as listas de swap usam
  if(/lacrad|lacre|novo/.test(l)) return 'Lacrado';
  if(/\bgrade\b/.test(l)) return 'Seminovo';
  return null;
}
function isSectionCond(line){
  if(/r\$|💸|💲/i.test(line)) return null;
  const l=line.toLowerCase();
  const temSpec=/\d+\s*(gb|tb|giga)/.test(l) || /(?:^|\D)(16|32|64|128|256|512|1024)(?:\D|$)/.test(l);
  if(/iphones?\b/.test(l) && /(seminovo|swap|cpo|lacrad|semi novo|vitrin|r[eé]plica|avarias|mensagem)/.test(l) && !temSpec) return lineCond(line);
  if(/^\s*[^a-z0-9]*\s*(?:iphones?|macbooks?|ipads?|apple\s*watch|watch)?\s*(seminovos?|lacrados?|cpo|swap|r[eé]plica|vitrin)\s*[^a-z0-9]*$/.test(l)) return lineCond(line);
  // Cabeçalho de condição sem a palavra do produto e com palavra antes
  // (ex.: "CHEGOU SEMI NOVO 🇺🇸", "CHEGUO SEMI NOVO"): linha curta, sem preço
  // e sem especificação (GB), trazendo a condição. Sem isso, a lista inteira
  // cai no padrão Lacrado. Não vale pra linha com produto (ex.: "iphone 17
  // seminovo"), que é modelo, não seção.
  if(!temSpec && !/iphones?|macbooks?|ipads?|apple\s*watch|\bwatch\b/.test(l) && /(semi\s*novo|seminovo|lacrados?|cpo|swap|vitrin)/.test(l)) return lineCond(line);
  return null;
}
function sectionBrandOf(line){ const l=line.toLowerCase(); if(/macbooks?/.test(l)) return 'macbook'; if(/ipads?/.test(l)) return 'ipad'; if(/apple\s*watch|\bwatch\b/.test(l)) return 'watch'; if(/iphones?/.test(l)) return 'iphone'; return 'iphone'; }
const COLOR_MAP=[
  [/night\s*sky|nigh\s*sky/,'Preto'],[/space\s*gr[ae]y|grafite|graphite|cinza|\bgr[ae]y\b/,'Grafite'],
  [/teal|\bsage\b/,'Verde'],[/ultramarine/,'Azul'],[/indigo|\u00edndigo/,'Azul'],[/citrus|c\u00edtrus|citrico|citr\u00edco/,'Amarelo'],
  [/clacier/,'Glacial'],[/\bsky\b/,'Azul'],
  [/light\s*gold|dourado|\bgold\b/,'Dourado'],[/lil[aá]s|lavanda|lavender/,'Lilás'],
  [/burgundy|burgandy|bordo|vinho|cherry|bord[oô]/,'Bordô'],[/glacial|glacier/,'Glacial'],
  [/desert/,'Desert'],[/natural/,'Natural'],[/titan|tit[aâ]nio/,'Titânio'],
  [/branco|white|wihte|starl?ight|star\s*white|\bstar\b/,'Branco'],[/sulver|silver|prata|prateado/,'Prata'],
  [/midnight|midnght|\bpreto\b|\bblack\b/,'Preto'],[/azul|\bblue\b/,'Azul'],
  [/verde|green/,'Verde'],[/roxo|purple/,'Roxo'],[/rosa|\brose\b|pink/,'Rosa'],
  [/amarelo|yellow/,'Amarelo'],[/laranja|orange/,'Laranja'],[/vermelho|\bred\b/,'Vermelho'],[/bronze/,'Bronze'],
  [/\bbege\b|beige/,'Bege'],[/stealth/,'Stealth']
];
// Emoji de cor vira cor em português (ex.: "💙 💰8.900" = Azul, "⚫️10450" = Preto).
const EMOJI_COLORS=[
  ['🟣','Roxo'],['🟠','Laranja'],['🔴','Vermelho'],['🟢','Verde'],['🟡','Amarelo'],
  ['🔵','Azul'],['⚫','Preto'],['⚪','Branco'],['🟤','Marrom'],['🩵','Azul'],
  ['💙','Azul'],['💚','Verde'],['💜','Roxo'],['🧡','Laranja'],['💛','Amarelo'],
  ['❤️','Vermelho'],['♥️','Vermelho'],['🖤','Preto'],['🤍','Branco'],['🤎','Marrom'],
  ['🩷','Rosa'],['🍷','Bordô'],['🩶','Grafite'],['⬛','Preto'],['⬜','Branco'],
  ['🟥','Vermelho'],['🟧','Laranja'],['🟨','Amarelo'],['🟩','Verde'],['🟦','Azul'],
  ['🟪','Roxo'],['🟫','Marrom']
];
/* ---------- CORES OFICIAIS POR MODELO (Apple Brasil) ----------
   iPhone 15: Preto, Azul, Verde, Amarelo, Rosa
   iPhone 15 Pro: Titânio Preto/Branco/Azul/Natural
   iPhone 16: Preto, Branco, Rosa, Verde-acinzentado (Teal), Ultramarino
   iPhone 16 Pro: Titânio Preto/Branco/Natural/Deserto
   iPhone 16e: Preto, Branco | iPhone 17e: Branco, Preto, Rosa-pálido
   iPhone 17: Preto, Branco, Azul-névoa, Sálvia, Lavanda
   iPhone 17 Air: Preto Espacial, Branco-nuvem, Dourado-claro, Azul-céu
   iPhone 17 Pro: Prateado, Laranja-cósmico, Azul-intenso
   iPhone 18 Pro: Preto, Prateado, Glacial, Bordô
   iPhone Duo: Branco-estrela, Céu Noturno
   iPad (A16): Prateado, Azul, Rosa, Amarelo | iPad Air: Cinza-espacial, Azul, Roxo, Estelar
   MacBook Air M4/M5: Azul-céu, Prateado, Estelar, Meia-noite | MacBook Pro: Prateado, Preto-espacial
   AirPods 4/Pro 3: Branco | AirPods Max: Meia-noite, Estelar, Azul, Roxo, Laranja */
function officialColor(line, modelName){
  const l=String(line||'').toLowerCase();
  const m=' '+(modelName||'').toLowerCase()+' ';
  const has=(...res)=>res.some(re=>re.test(l));
  // iPhone Duo (dobrável): só 2 cores, e "Night Sky" é nome oficial — não vira Preto
  if(/\bduo\b/.test(m)){
    if(has(/night\s*sky|nigh\s*sky|nighty\s*sky|sky\s*night|\bc\u00e9u\s*noturno\b|\bpreto\b|\bblack\b|\bazul\b|\bblue\b/)) return 'Céu Noturno';
    if(has(/star\s*white|branco[\s-]*estrela|\bbranco\b|\bwhite\b|silver|prata/)) return 'Branco-estrela';
    return null;
  }
  // iPhone 18 Pro / Pro Max
  if(/iphone 18 pro/.test(m)){
    if(has(/burgundy|burgandy|bord\u00f4|\bbord[o\u00f4]\b|\bbord\b|vinho|cherry|vermelho|\bred\b/)) return 'Bordô';
    if(has(/glacier|glacial|clacier/)) return 'Glacial';
    if(has(/silver|prata|prateado/)) return 'Prateado';
    if(has(/\bpreto\b|\bblack\b/)) return 'Preto';
    if(has(/\bazul\b|\bblue\b/)) return 'Glacial';
    if(has(/\bbranco\b|\bwhite\b/)) return 'Prateado';
    return null;
  }
  // iPhone 17 Pro / Pro Max
  if(/iphone 17 pro/.test(m)){
    if(has(/cosmic\s*orange|c\u00f3smico|\blaranja\b/)) return 'Laranja-cósmico';
    if(has(/deep\s*blue|azul[\s-]*intenso|azul[\s-]*profundo|\bazul\b|\bblue\b/)) return 'Azul-intenso';
    if(has(/silver|prata|prateado/)) return 'Prateado';
    if(has(/\blaranja\b|orange/)) return 'Laranja-cósmico';
    if(has(/\bbranco\b|\bwhite\b/)) return 'Prateado';
    return null;
  }
  // iPhone 17 Air
  if(/iphone 17 air/.test(m)){
    if(has(/space\s*black|preto[\s-]*espacial/)) return 'Preto Espacial';
    if(has(/cloud\s*white|branco[\s-]*nuvem/)) return 'Branco-nuvem';
    if(has(/light\s*gold|dourado[\s-]*claro/)) return 'Dourado-claro';
    if(has(/sky\s*blue|azul[\s-]*c\u00e9u|\bazul\b|\bblue\b/)) return 'Azul-céu';
    if(has(/\bpreto\b|\bblack\b/)) return 'Preto Espacial';
    if(has(/\bbranco\b|\bwhite\b/)) return 'Branco-nuvem';
    if(has(/amarelo|yellow|dourado/)) return 'Dourado-claro';
    return null;
  }
  // iPhone 17 / 17e
  if(/iphone 17e/.test(m)){
    if(has(/rosa[\s-]*p\u00e1lido|pale\s*pink/)) return 'Rosa-pálido';
    if(has(/\bbranco\b|\bwhite\b/)) return 'Branco';
    if(has(/\bpreto\b|\bblack\b/)) return 'Preto';
    return null;
  }
  if(/iphone 17\b/.test(m)){
    if(has(/lavender|lavanda|lil\u00e1s/)) return 'Lavanda';
    if(has(/\bsage\b|s\u00e1lvia/)) return 'Sálvia';
    if(has(/mist\s*blue|azul[\s-]*n\u00e9voa|\bazul\b|\bblue\b/)) return 'Azul-névoa';
    if(has(/\bbranco\b|\bwhite\b/)) return 'Branco';
    if(has(/\bpreto\b|\bblack\b/)) return 'Preto';
    if(has(/\bverde\b|\bgreen\b/)) return 'Sálvia';
    if(has(/\broxo\b|roxa|purple/)) return 'Lavanda';
    return null;
  }
  // iPhone 16 Pro / Pro Max
  if(/iphone 16 pro/.test(m)){
    if(has(/desert|deserto/)) return 'Titânio Deserto';
    if(has(/natural/)) return 'Titânio Natural';
    if(has(/\bbranco\b|\bwhite\b|silver|prata/)) return 'Titânio Branco';
    if(has(/\bpreto\b|\bblack\b/)) return 'Titânio Preto';
    return null;
  }
  // iPhone 16 / 16 Plus / 16e
  if(/iphone 16/.test(m)){
    if(has(/\bteal\b|verde[\s-]*acinzentado|azul[\s-]*petr\u00f3leo|\bverde\b|\bgreen\b/)) return 'Verde-acinzentado';
    if(has(/ultramarine|ultramarino|\bazul\b|\bblue\b/)) return 'Ultramarino';
    if(has(/\brosa\b|\brose\b|\bpink\b/)) return 'Rosa';
    if(has(/\bbranco\b|\bwhite\b/)) return 'Branco';
    if(has(/\bpreto\b|\bblack\b/)) return 'Preto';
    return null;
  }
  // iPhone 15 Pro / Pro Max
  if(/iphone 15 pro/.test(m)){
    if(has(/\bazul\b|\bblue\b/)) return 'Titânio Azul';
    if(has(/natural/)) return 'Titânio Natural';
    if(has(/\bbranco\b|\bwhite\b|silver|prata/)) return 'Titânio Branco';
    if(has(/\bpreto\b|\bblack\b/)) return 'Titânio Preto';
    return null;
  }
  // iPhone 15 / 15 Plus
  if(/iphone 15/.test(m)){
    if(has(/\brosa\b|\brose\b|\bpink\b/)) return 'Rosa';
    if(has(/amarelo|yellow/)) return 'Amarelo';
    if(has(/\bverde\b|\bgreen\b/)) return 'Verde';
    if(has(/\bazul\b|\bblue\b/)) return 'Azul';
    if(has(/\bpreto\b|\bblack\b/)) return 'Preto';
    return null;
  }
  // iPad Air / iPad Pro / iPad (A16)
  if(/ipad air/.test(m)){
    if(has(/\bbranco\b|\bwhite\b/)) return 'Estelar';
    if(has(/cinza[\s-]*espacial|space\s*gr[ae]y|grafite/)) return 'Cinza-espacial';
    if(has(/\bazul\b|\bblue\b/)) return 'Azul';
    if(has(/\broxo\b|purple/)) return 'Roxo';
    if(has(/starlight|estelar/)) return 'Estelar';
    return null;
  }
  if(/ipad pro/.test(m)){
    if(has(/preto[\s-]*espacial|space\s*black/)) return 'Preto-espacial';
    if(has(/prateado|silver|prata/)) return 'Prateado';
    return null;
  }
  if(/ipad/.test(m)){
    if(has(/prateado|silver|prata|\bbranco\b|\bwhite\b/)) return 'Prateado';
    if(has(/cinza[\s-]*espacial|space\s*gr[ae]y|grafite/)) return 'Cinza-espacial';
    if(has(/\bazul\b|\bblue\b/)) return 'Azul';
    if(has(/\brosa\b|\bpink\b/)) return 'Rosa';
    if(has(/amarelo|yellow/)) return 'Amarelo';
    if(has(/\broxo\b|purple/)) return 'Roxo';
    return null;
  }
  // MacBook Air / Pro / Neo
  if(/macbook neo/.test(m)){
    if(has(/citrus|c\u00edtrus|citrico|citr\u00edco/)) return 'Cítrus';
    if(has(/\bblush\b/)) return 'Blush';
    if(has(/indigo|\u00edndigo/)) return 'Índigo';
    if(has(/sulver|silver|prata|prateado/)) return 'Prateado';
    return null;
  }
  // Oura Ring: Brushed Silver (Prateado), Stealth, Preto
  if(/oura/.test(m)){
    if(has(/brushed\s*silver|sulver|silver|prata|prateado/)) return 'Prateado';
    if(has(/stealth/)) return 'Stealth';
    if(has(/\bblack\b|\bpreto\b/)) return 'Preto';
    return null;
  }
  if(/macbook air/.test(m)){
    if(has(/sky\s*blue|azul[\s-]*c\u00e9u/)) return 'Azul-céu';
    if(has(/prateado|silver|prata|\bbranco\b|\bwhite\b/)) return 'Prateado';
    if(has(/starlight|estelar/)) return 'Estelar';
    if(has(/midnight|meia[\s-]*noite/)) return 'Meia-noite';
    return null;
  }
  if(/macbook pro/.test(m)){
    if(has(/preto[\s-]*espacial|space\s*black|cinza[\s-]*espacial/)) return 'Preto-espacial';
    if(has(/prateado|silver|prata|\bbranco\b|\bwhite\b/)) return 'Prateado';
    return null;
  }
  // Apple Watch: Dark Bronze, Rose Gold, Light Gold, Jet Black, Space Gray
  if(/apple watch/.test(m)){
    if(has(/dark\s*bronze|bronze[\s-]*escuro/)) return 'Bronze-escuro';
    if(has(/rose\s*gold|ouro[\s-]*rosa/)) return 'Ouro-rosa';
    if(has(/light\s*gold|dourado[\s-]*claro/)) return 'Dourado-claro';
    if(has(/jet\s*black/)) return 'Preto';
    if(has(/space\s*gr[ae]y|cinza[\s-]*espacial/)) return 'Cinza-espacial';
    if(has(/midnight|meia[\s-]*noite/)) return 'Meia-noite';
    if(has(/starlight|estelar/)) return 'Estelar';
    return null;
  }
  // iMac M4: Prateado, Azul, Roxo, Rosa, Laranja, Amarelo, Verde
  if(/\bimac\b/.test(m)){
    if(has(/prateado|silver|prata/)) return 'Prateado';
    if(has(/\bazul\b|\bblue\b/)) return 'Azul';
    if(has(/\broxo\b|purple/)) return 'Roxo';
    if(has(/\brosa\b|\bpink\b/)) return 'Rosa';
    if(has(/\blaranja\b|orange/)) return 'Laranja';
    if(has(/amarelo|yellow/)) return 'Amarelo';
    if(has(/\bverde\b|\bgreen\b/)) return 'Verde';
    return null;
  }
  // Mac Studio: só Prateado
  if(/mac\s*studio/.test(m)){
    if(has(/silver|prata|prateado|\bbranco\b|\bwhite\b/)) return 'Prateado';
    return null;
  }
  // AirPods Max (os outros AirPods só existem em Branco)
  if(/airpods max/.test(m)){
    if(has(/midnight|meia[\s-]*noite/)) return 'Meia-noite';
    if(has(/\bblack\b|\bpreto\b/)) return 'Meia-noite';
    if(has(/starlight|estelar/)) return 'Estelar';
    if(has(/\bazul\b|\bblue\b/)) return 'Azul';
    if(has(/\broxo\b|purple/)) return 'Roxo';
    if(has(/\blaranja\b|orange/)) return 'Laranja';
    return null;
  }
  return null;
}
function detectColors(line, modelName){
  const out=[];
  const push=(c)=>{ if(c && !out.includes(c)) out.push(c); };
  // cada trecho separado por / | , ; ou " e " tem no máximo uma cor por palavra
  // (ex.: "Titânio Natural / Preto / Azul" -> 3 cores; "⚪️⚫️🟣" -> 3 emojis)
  const segs=String(line||'').split(/[\/|,;]+|\s+e\s+/);
  for(const seg of segs){
    const oficial=officialColor(seg, modelName);
    if(oficial){ push(oficial); continue; }
    const l=seg.toLowerCase();
    let achou=false;
    for(const [re,name] of COLOR_MAP){ if(re.test(l)){ const tr=officialColor(name, modelName); push(tr||name); achou=true; break; } }
    if(achou) continue;
    const ems=[];
    for(const [em,name] of EMOJI_COLORS){ const i=seg.indexOf(em); if(i>=0) ems.push([i,name]); }
    ems.sort((a,b)=>a[0]-b[0]);
    for(const [,name] of ems){ const tr=officialColor(name, modelName); push(tr||name); }
  }
  return out;
}
function detectColor(line, modelName){ const l=line.toLowerCase();
  const oficial=officialColor(line, modelName); if(oficial) return oficial;
  let generica=null;
  for(const [re,name] of COLOR_MAP){ if(re.test(l)){ generica=name; break; } }   // a palavra manda; o emoji só vale quando não há palavra
  if(!generica) for(const [em,name] of EMOJI_COLORS){ if(line.includes(em)){ generica=name; break; } }
  if(generica){
    // a cor genérica também vira o nome oficial do modelo: 🧡 no 17 Pro = Laranja-cósmico,
    // 💙 no 18 Pro = Glacial, 🤍 no 17 Air = Branco-nuvem, 💙 no Duo = Céu Noturno
    const traduzida=officialColor(generica, modelName);
    return traduzida || generica;
  }
  return null; }
function soContinuacao(line){
  let t=line.toLowerCase();
  t=t.replace(/(?:r\$|💸|💵|💰|💲|\$)\s*[:：]?\s*\*?\s*[\d.,]+/g,' ');
  t=t.replace(/\b\d{1,2}\s*\/\s*\d{1,4}\b/g,' ');
  t=t.replace(/\b\d+[.,]?\d*\s*(gb|tb|gigas?|mah|w)\b/g,' ');
  t=t.replace(/\b\d{1,2}\s*ram\b/g,' ').replace(/\bram\b/g,' ');
  t=t.replace(/\b(16|32|64|128|256|512|1024)\s*g?\b/g,' ');
  t=t.replace(/bateria|anatel|e?sim|assis|as ?is|\bnovo\b|lacrad\w*|ativad[oa]|seminovo\w*|\bcpo\b|\bswap\b|vitrin\w*|usado|caixa\s*aberta/g,' ');
  for(const c of COLORS) t=t.replace(new RegExp('(?<![a-z0-9ç-ÿ])'+esc(c)+'(?![a-z0-9ç-ÿ])','g'),' ');   // cor só como palavra inteira: "teal" não pode comer o "teal" de "stealth"
  t=t.replace(/\bcaixa\s*aberta\b/g,' ').replace(/\bcaixa\b/g,' ').replace(/\baberta\b/g,' ');
  const tokens=t.replace(/[^a-z0-9]/g,' ').split(/\s+/).filter(tk=>tk.length>1);
  return !tokens.some(tok=>/[a-z]/.test(tok));
}
function isDivider(line){
  if(/^[\s━─═\-_=·.]{3,}$/.test(line)) return true;   // linha só de traços (━━━), que toda loja usa como separador
  return /linha (redmi|poco|realme|hotwav|xiaomi)|tablets|smartwatch|🎧|fones|carregadores|acess[oó]rios|🔥\s*(realme|xiaomi|hotwav|oukitel|go mi|poco)\b|a series|c series|m series|x series|f series|\d+ series/i.test(line);
}
// PERFUME (fora do escopo, regra do Walter 10/12/2026): linha de catálogo de
// perfume não é produto — pula a linha inteira, antes de virar cabeçalho ou
// registro. "Honor"/"Galaxy" de perfume (Risala, Bade Al Oud, Galaxy Sport)
// viravam marca de celular e o preço das linhas seguintes grudava no
// cabeçalho, gerando 7 "problemas" a cada catálogo da TOP ELETRÔNICOS (ex.:
// "Honor Ciel Elite Risala - R$ 145 Unissex", "Galaxy Sport -R$ 130
// Masculino") — sem nunca virar oferta no site (a validação já descartava).
// Perfume tem gênero (Unissex/Masculino/Feminino, com os erros de digitação e
// as grafias FR/ES que o fornecedor usa), selo Anvisa, EDT/EDP, ml, Oud,
// Risala ou a palavra perfume/decante — nada disso existe numa lista de
// celular. Só pula se a linha NÃO trouxer indício de aparelho (GB/TB ou
// iphone/ipad/macbook/watch), pra não perder uma oferta de relógio com
// pulseira "feminina", por exemplo.
function isLinhaPerfume(line){
  const l=String(line||'').toLowerCase();
  const ehPerfume=/\b(unis\w*|mascul\w*|maculin\w*|fem[ei]nin\w*|femino|femme|homme)\b|\bselo\s+anvisa\b|\bdecante?s?\b|\bed[tp]\b|\b\d+\s?ml\b|\boud\b|\brisala\b|\bperfume\b/.test(l);
  if(!ehPerfume) return false;
  if(/\b\d+\s*(gb|tb)\b/.test(l) || /\b(iphone|ipad|macbook|apple\s*watch|watch|airpods)\b/.test(l)) return false;
  return true;
}
// Lê o texto de UMA loja e devolve os registros (modelo, preço, cor, condição, loja, telefone).
// ---------- validação automática ----------
// O parser não deixa dado errado sair: preço absurdo, nome com lixo de condição,
// ou condição Lacrado numa linha que fala CPO/vitrine/swap/seminovo.
// O registro errado é descartado (não entra nas listas nem no site) e o problema
// vai pra lista de problemas — o bot publica no dados.json pra Joia ver e corrigir,
// sem o Walter precisar revisar tudo.
let problemasValidacao=[];
export function pegarProblemasValidacao(){ const p=[...new Set(problemasValidacao)]; problemasValidacao=[]; return p; }
function validarRegistros(records){
  const validos=[];
  // ESCOPO (regra do Walter, 10/12/2026): o Buscador só captura celular, tablet,
  // produto Apple e relógio (qualquer marca). Fora do escopo: perfume,
  // robô/aspirador, Oura, fonte/cabo e outros acessórios — descarte, não
  // invente preço. Oura Ring NÃO é relógio.
  const APPLE_BRANDS=['apple','iphone','ipad','macbook','airpods','apple watch','airtag','pencil','teclado','trackpad','mouse','imac','mac studio','mac mini','apple pencil'];
  for(const r of records){
    const nome=String(r.name||'').toLowerCase();
    const raw=String(r.raw||'').toLowerCase();
    // Mantém se: (a) produto Apple; (b) tem armazenamento (celular/tablet
    // sempre têm); (c) o nome indica tablet (pad/tab) sem armazenamento
    // listado (ex.: "redmi pad pro"); ou (d) é relógio — marca 'garmin' ou
    // 'apple watch', nome com "watch" (Xiaomi Watch, Galaxy Watch), ou tamanho
    // de relógio em mm (38–49mm). Perfume ("Honor"/"Galaxy" de perfume) NÃO é
    // celular — sem armazenamento e sem ser Apple nem relógio, cai aqui.
    const ehApple=APPLE_BRANDS.includes(r.brand) || /iphone|ipad|macbook|apple watch|airpods|airtag|apple pencil|\bpencil\b|magic keyboard|magic mouse|magic trackpad|smart folio|smart keyboard|\bimac\b|mac studio|mac mini/.test(nome);
    const ehTablet=/\bpad\b|\btab\b|\btablet\b/.test(nome);
    const ehRelogio=r.brand==='garmin' || r.brand==='apple watch' || /\bwatch\b/.test(nome) || /\b(38|40|41|42|43|44|45|46|49)\s?mm\b/.test(nome) || (r.wsize && /^(38|40|41|42|43|44|45|46|49)mm$/.test(r.wsize));
    if(!ehApple && !r.storage && !ehTablet && !ehRelogio){
      // Categoria CONHECIDA fora do escopo (aspirador/robô Xiaomi, fone não-Apple
      // tipo Redmi Buds/Airdots — HM COMPANY, 15/12/2026; cabo/fonte/carregador
      // tipo "cabo usb c foxconn" R$20 e "fonte usb original china" R$30 — MCSP,
      // 15/12/2026; caixa de som tipo "caixa de som xiaomi" R$130 — TOP
      // ELETRÔNICOS, 22/12/2026; moto elétrica tipo "moto eletrica" R$4.750 —
      // Axin Liao, 26/12/2026): descarte silencioso, igual à linha de perfume.
      // O registro já era descartado certo e nunca virava oferta; só gerava
      // "problemas" a cada lista. Fora do escopo DESCONHECIDO continua indo pra
      // problemas (pode ser aparelho lido errado, ex.: celular sem armazenamento).
      // CUIDADO: "moto" sozinho é Motorola ("moto g06") — só o veículo
      // ("moto/motocicleta/bicicleta/patinete elétrica") descarta em silêncio;
      // "moto g06" sem armazenamento continua gerando problema.
      const foraConhecido=r.brand==='robo' || r.brand==='cabo' || r.brand==='fonte' || /^(aspirador|robo)\b/.test(nome) || /\b(fone|buds|airdots|cabo|fonte|carregador|soundbar|speaker)\b/.test(nome) || /\bcaixa\s+(de\s+)?som\b/.test(nome) || /\b(moto|motocicleta|bicicleta|patinete|scooter)\s+el[ée]tric[ao]s?\b/.test(nome) || /\bmotocicleta\b/.test(nome);
      if(!foraConhecido) problemasValidacao.push(`fora do escopo "${r.name}" — R$${r.price} (${r.store||'?'})`);
      continue;
    }
    // iPhone sem número de modelo ("iphone 128GB", sem 11–18) não é produto:
    // é preço de outro aparelho (ex.: Oukitel/X26 R$ 690) que grudou num "iPhone"
    // solto. Descarta — senão vira um card "iPhone 128GB R$ 690" errado no site.
    if(r.brand==='iphone' && !/\b1[1-8]e?\b|\bduo\b/.test(nome)){ problemasValidacao.push(`iphone sem modelo "${r.name}" — R$${r.price} (${r.store||'?'})`); continue; }
    // Correção de typo do fornecedor (autorizada pelo Walter 08/12): Vivoactive 5 Branco
    // vem como R$100 na lista, mas as outras cores são R$1.410/R$1.500 — era R$1.100.
    if(/vivo ?active|vivoctive/.test(nome) && /\b5\b/.test(nome) && r.color==='Branco' && r.price===100) r.price=1100;
    const ehAcessorio=/\bcabo\b|\bfonte\b|\bcarregador\b|\bcapa\b|\bcase\b|pel[ií]cula|\badaptador\b/.test(nome);
    // "watch" só é aparelho (mín. R$300) se for Apple Watch; Xiaomi Watch é mais barato (R$250+), usa o mínimo de acessório
    const ehAparelho=(/iphone|ipad|macbook/.test(nome) || (/watch/.test(nome) && !/xiaomi/.test(nome))) && !ehAcessorio;
    // Celular/tablet (tem armazenamento) custa no mínimo R$300, qualquer marca.
    // Sem isso, "128GB" lido como preço virava um Hotwav de R$128 no site
    // (11/12/2026, TOP ELETRÔNICOS). Acessório Apple sem armazenamento
    // (AirTag R$250, Pencil) e relógio seguem com o mínimo baixo.
    const precoMin=((ehAparelho || (r.storage && !ehRelogio)) && !ehAcessorio)?300:20;
    const precoMax=/macbook|mac studio|\bimac\b/.test(nome)?60000:30000;
    if(!(r.price>=precoMin && r.price<=precoMax)){ problemasValidacao.push(`preço absurdo R$${r.price} — ${r.name} (${r.store||'?'})`); continue; }
    if(!nome.trim()){ problemasValidacao.push(`sem modelo — preço R$${r.price} (${r.store||'?'})`); continue; }
    if(/cpo|vitrin|swap|seminovo|usado|lacrado/i.test(nome)){ problemasValidacao.push(`nome com lixo "${r.name}" — R$${r.price} (${r.store||'?'})`); continue; }
    if(r.cond==='Lacrado' && /cpo|vitrin|swap|seminovo|usado/i.test(raw)){ problemasValidacao.push(`condição errada (Lacrado mas a linha fala usado/CPO) "${r.name}" — R$${r.price} (${r.store||'?'})`); continue; }
    validos.push(r);
  }
  // iPhone 14 e 14 Plus NÃO são lacrados (Walter, 22/12/2026): a MCSP listou
  // iPhone 14 128GB "Lacrado" R$ 1.730, mais barato que o seminovo de
  // R$ 1.800 — classificação errada. Qualquer registro desses modelos
  // (só 14 e 14 Plus, não Pro/Pro Max) como Lacrado vira Seminovo.
  for(const r of validos){
    if(r.cond==='Lacrado' && /^iphone 14( plus)?$/.test(String(r.name||'').toLowerCase().trim())) r.cond='Seminovo';
  }
  // Lacrado mais barato OU IGUAL ao Seminovo do mesmo produto (mesma loja, modelo,
  // armazenamento, RAM, tela, variante, cor): lacrado de verdade sempre custa
  // mais que usado. Preço igual também é erro de classificação (ex.: EMILIO SHOP,
  // iPhone 15 256GB Preto Lacrado R$ 2.750 e Seminovo R$ 2.750 — o lacrado é o
  // mesmo aparelho lido errado) — reclassifica pra Seminovo em vez de mostrar
  // um "lacrado" impossível no site.
  const menorSemi=new Map();
  for(const r of validos){
    if(r.cond==='Seminovo'){
      const k=[r.brand,r.name,r.storage||'',r.ram||'',r.size||'',r.variant||'',r.color||''].join('|');
      if(!menorSemi.has(k) || r.price<menorSemi.get(k)) menorSemi.set(k,r.price);
    }
  }
  for(const r of validos){
    if(r.cond==='Lacrado'){
      const k=[r.brand,r.name,r.storage||'',r.ram||'',r.size||'',r.variant||'',r.color||''].join('|');
      const ps=menorSemi.get(k);
      if(ps!=null && r.price<=ps) r.cond='Seminovo';
    }
  }
  // GÊMEO parser×IA (Prata Cell, 18/12/2026): a mesma oferta lida duas vezes —
  // uma sem variante (e às vezes "Lacrado" pelo padrão) e outra com variante
  // (E-Sim) e a condição certa (Seminovo). Mesmo produto/cor/preço, um com
  // variante e outro sem: é UM aparelho só, fica o com variante. Ex.: Prata
  // Cell, iPhone 13 128GB Rosa Lacrado R$ 1.675 + o mesmo E-Sim Seminovo
  // R$ 1.675 — o lacrado era o seminovo americano lido sem a seção.
  // Variante diferente dos DOIS lados (HN × E-Sim) é oferta distinta: fica.
  const gruposGemeos=new Map();
  for(const r of validos){
    const k=[r.brand,r.name,r.storage||'',r.ram||'',r.size||'',r.color||'',r.price].join('|');
    if(!gruposGemeos.has(k)) gruposGemeos.set(k,[]);
    gruposGemeos.get(k).push(r);
  }
  const descartar=new Set();
  const vistos=new Set();
  for(const r of validos){
    const k=[r.brand,r.name,r.storage||'',r.ram||'',r.size||'',r.variant||'',r.color||'',r.cond,r.price].join('|');
    if(vistos.has(k)) descartar.add(r); else vistos.add(k);
  }
  for(const g of gruposGemeos.values()){
    if(g.length<2) continue;
    const comVariante=g.filter(r=>r.variant);
    if(!comVariante.length) continue;
    for(const r of g){
      if(r.variant) continue;
      if(comVariante.some(v=>v.cond===r.cond || (r.cond==='Lacrado' && v.cond!=='Lacrado'))) descartar.add(r);
    }
  }
  return descartar.size?validos.filter(r=>!descartar.has(r)):validos;
}

function parseLoja(text, store, contact){
  // "14 128cpo" / "15 256cpo" — o "cpo" grudado no número é CPO, não Lacrado.
  // Normaliza pra "128GB CPO" pra condição, nome e armazenamento lerem certo.
  text=String(text||'').replace(/(\d+)\s*cpo\b/gi, '$1GB CPO');
  let header=null, headerCond=null, headerPrice=null, headerPriceFromModel=false, section=null, secBrand=null, sectionVariant=null, pendingColors=[];
  // Prefixo de acessório: quando o tipo do acessório vem numa linha sozinha como
  // título (ex.: "SMART FOLIO" e na linha de baixo "iPad Air 13\" Preto R$ 980"),
  // o título vale como prefixo do próximo produto — senão o item vira o tablet.
  let prefixoAcessorio=null;
  const flushPending=()=>{ if(pendingColors.length && header && headerPrice!=null){ for(const cc of pendingColors) records.push({...header,price:headerPrice,store,contact,cond:headerCond||'Lacrado',color:cc,raw:''}); pendingColors=[]; } };
  const records=[];
  for(let raw of String(text||'').split('\n')){
    let line=raw.replace(/\s+$/,'');
    if(!line.trim()) continue;
    // linha só com telefone (ex.: "(11) 98765-4321") não é preço nem modelo
    if(!/[a-zA-ZÀ-ÿ]/.test(line) && line.replace(/\D/g,'').length>=10) continue;
    // PERFUME: linha de catálogo de perfume não é produto — pula antes de
    // virar cabeçalho ou registro (ver isLinhaPerfume).
    if(isLinhaPerfume(line)) continue;
    // "Lacrado" sozinho logo após um modelo é a condição DELE, não uma nova seção
    if(header && /^(lacrados?|seminovos?|semi novo|cpo|swap)$/i.test(line.trim().replace(/^[*\s]+|[*\s]+$/g,''))){
      const _lc=lineCond(line); if(_lc) headerCond=_lc; continue;
    }
    const sc=isSectionCond(line); if(sc){ flushPending(); section=sc; secBrand=sectionBrandOf(line); sectionVariant=parseVariant(line); header=null; headerCond=null; headerPrice=null; pendingColors=[]; prefixoAcessorio=null; continue; }
    // Cabeçalho SÓ de variante ("🇺🇸 AMERICANO", "IPHONES AMERICANOS", "E-SIM",
    // "MODELOS HN"): a variante vale pra seção inteira e a condição da seção
    // anterior CONTINUA (americano dentro dos seminovos continua Seminovo —
    // Prata Cell, 18/12/2026: sem isso a seção caía no padrão Lacrado e sem
    // variante, duplicando a oferta que a IA lia como Seminovo E-Sim).
    // Variante sozinha logo após um modelo é a variante DELE, não seção nova.
    const _sv=parseVariant(line);
    if(_sv && !/r\$|💸|💲/i.test(line) && !/\d+\s*(gb|tb)/i.test(line) && !/\b1[1-8]e?\b|\bduo\b/.test(line.toLowerCase())){
      if(header && headerPrice==null && /^[^a-z0-9]*(hn|e[-\s]?sim(\s+chip)?|ll\s*\/\s*a|j\s*\/\s*p|americano)[^a-z0-9]*$/i.test(line.trim())){ header.variant=_sv; continue; }
      flushPending(); sectionVariant=_sv; header=null; headerCond=null; headerPrice=null; pendingColors=[]; prefixoAcessorio=null; continue;
    }
    // divisor só de traços (━━━) separa modelos DENTRO da mesma seção — não zera a seção
    // (ex.: "IPHONES SEMINOVOS" com ━━━ entre cada modelo). Só um divisor de marca/tipo zera.
    if(isDivider(line)){ flushPending(); if(!/^[\s━─═\-_=·.]{3,}$/.test(line)){ section=null; secBrand=null; sectionVariant=null; } header=null; headerCond=null; headerPrice=null; pendingColors=[]; prefixoAcessorio=null; }
    let prices=extractPrices(line);
    const pp=firstPricePos(line);
    const modelSrc=(pp!=null)?line.slice(0,pp):line;
    const model=parseModel(modelSrc);
    // Prefixo de acessório: título só com o tipo do acessório (ex.: "SMART FOLIO"
    // sozinho) vale como prefixo do próximo produto (ex.: "iPad Air 13\"" vira
    // "smart folio ipad air"). Sem isso o item perde o acessório e vira o tablet.
    // 1) Aplica o prefixo de uma linha ANTERIOR ao modelo atual — salvo se o modelo
    // atual já é um acessório (ex.: "SMART KEYBOARD" não herda "smart folio").
    const ehAcessorio = model && /^(smart\s+folio|smart\s+keyboard|magic\s+keyboard|magic\s+mouse|magic\s+trackpad|apple\s+pencil|pencil)\b/i.test(model.name);
    if(model && prefixoAcessorio && !ehAcessorio && !model.name.toLowerCase().includes(prefixoAcessorio)){
      model.name=prefixoAcessorio+' '+model.name;
    }
    if(model && prefixoAcessorio && !ehAcessorio) prefixoAcessorio=null;
    // 2) Detecta se ESTA linha é um título só com o tipo do acessório e guarda
    // como prefixo pro próximo produto.
    if(!prices.length){
      const txtAcess=clean(line).toLowerCase().replace(/\s+/g,' ').trim();
      const mAcess=txtAcess.match(/^(smart\s+folio|smart\s+keyboard|magic\s+keyboard(\s+folio)?|magic\s+mouse|magic\s+trackpad|apple\s+pencil|pencil)$/);
      if(mAcess) prefixoAcessorio=mAcess[1].replace(/\s+/g,' ');
    }
    // preço de 3 dígitos sem R$ (ex.: "🤍WHITE 900", "🖤BLACK 700"): só vale numa linha
    // de continuação (sem modelo), pra não confundir com "IPHONE 15 256" sem GB
    // linha de bateria ("🔋bateria 100", "🔋 100", "🪫90") NÃO é preço: o "100" não pode virar R$ 100
    if(!prices.length && !model && header && !/🔋|🪫|bateria|battery/i.test(line) && !/\d+\s*(gb|tb)\s*[\\/]/i.test(line)){
      const m3=line.match(/(?<![\d.,\/A-Za-z])(\d{3})(?![\d.,])(?!\s*(?:gb|tb|gigas?|mah|w|%|\/|mp|ghz|hz|mm|ml))/);
      if(m3) prices=[+m3[1]];
    }
    const novoProduto = line.includes('♻') ||
      /\b\d{2}\s?mm\b|\binch\b|polegada|apple\s?watch|smartwatch|\bwatch\b|air\s?pods?|\bserie\s+(se|ultra)\b|carregad|pulseira|\bfones?\b|fonte|\bcabo\b/i.test(line);
    if(novoProduto && !model){
      // linha de especificação do modelo atual (ex.: "(13 polegadas/16ram)"): não é produto novo,
      // é a RAM/tela do MacBook/iPad da linha anterior — junta no header em vez de zerar.
      // MAS se o header é iPhone e a linha tem tela de laptop/tablet (13"+) ou RAM,
      // não é especificação do iPhone — é outro produto (MacBook/iPad). Não junta.
      const ehSpec=/\(\s*\d{1,2}\s*(?:polegadas?|pol\.?|inch(?:es)?)\s*\/\s*\d{1,2}\s*ram\s*\)/i.test(line) || /\b\d{1,2}\s*ram\b/i.test(line) || /^\(?\s*\d{2}\s*mm\s*\)?$/i.test(line.trim());
      if(ehSpec && header && !(ehIphoneHeader(header) && temTelaOuRam(line))){
        const sp2=parseSpecs(line);
        if(sp2.ram && !header.ram) header.ram=sp2.ram;
        if(sp2.storage && !header.storage) header.storage=sp2.storage;
        const sz2=parseSize(line);
        if(sz2 && !header.size) header.size=sz2;
        // tamanho de relógio numa linha só, ex.: "(43mm)" sob "Garmin f 70": junta no nome (igual "garmin venu4 41mm")
        const mMm=line.match(/\(?\s*(\d{2})\s*mm\s*\)?/i);
        if(mMm && !/\b\d{2}\s*mm\b/i.test(header.name)) header.name=header.name+' '+mMm[1]+'mm';
        continue;
      }
      flushPending(); header=null; headerCond=null; headerPrice=null; continue;
    }
    const lc=lineCond(line);
    const colsLine=detectColors(line, model?model.name:(header?header.name:null));
    // linha que é só o nome da loja (ex.: rodapé "📞 PRATA CELL") não é cor — "Prata" não vira oferta
    const txtLimpo=clean(line).toLowerCase().replace(/\s+/g,' ').trim();
    const ehRodape=!!store && txtLimpo===String(store).toLowerCase().trim();
    // variante da seção (cabeçalho AMERICANO/E-SIM/HN) vale pro item sem variante própria
    if(model && !model.variant && sectionVariant && model.brand==='iphone') model.variant=sectionVariant;
    if(model && prices.length){
      const cond=lc || (secBrand===model.brand?section:null) || 'Lacrado';
      const cs=colsLine.length?colsLine:[null];
      for(const p of prices) for(const cc of cs) records.push({...model,price:p,store,contact,cond,color:cc,raw:line.trim()});
      flushPending(); header=model; headerCond=cond; headerPrice=prices[0]; headerPriceFromModel=true; pendingColors=[];
    } else if(model && !prices.length){
      flushPending(); header=model; headerCond=lc || (secBrand===model.brand?section:null) || 'Lacrado'; headerPrice=null; headerPriceFromModel=false; pendingColors=[];
    } else if(prices.length && header && ehIphoneHeader(header) && temTelaOuRam(line)){
      // Linha de MacBook/iPad após um iPhone (ex.: HYH "14\" 16GB Branco 8900" sob
      // "iPhone 15 128GB"): não é continuação do iPhone — é outro produto.
      // Tela 14"/16" = MacBook Pro (iPad vai até 13", Air é 13"/15"). Recupera a
      // oferta como MacBook Pro em vez de criar um "iPhone 15 14\"" impossível.
      // Outras telas (13"/15") são ambíguas (Air/Pro/iPad) — não cria registro.
      const szMB=parseSize(line);
      const nMB=szMB?parseFloat(szMB):0;
      if(nMB===14 || nMB===16){
        const spMB=parseSpecs(modelSrc);
        const condMB=lc || 'Lacrado';
        const csMB=colsLine.length?colsLine:[null];
        for(const p of prices) for(const cc of csMB) records.push({brand:'apple',name:'macbook pro',storage:spMB.storage||null,ram:spMB.ram||null,size:szMB,variant:null,price:p,store,contact,cond:condMB,color:cc,raw:line.trim()});
        // vira o header: as próximas linhas de MacBook Pro 14" (só tela/cor/preço)
        // continuam nele via soContinuacao, em vez de sumirem sem header.
        flushPending(); header={brand:'apple',name:'macbook pro',storage:spMB.storage||null,ram:spMB.ram||null,size:szMB,variant:null}; headerCond=condMB; headerPrice=prices[0]; headerPriceFromModel=false; pendingColors=[];
      } else {
        flushPending(); header=null; headerCond=null; headerPrice=null; pendingColors=[];
      }
    } else if(prices.length && header && soContinuacao(modelSrc)){
      const cond=lc || headerCond || 'Lacrado';
      headerPrice=prices[0]; headerPriceFromModel=false;
      prefixoAcessorio=null;
      // "(CAIXA ABERTA)" vale só pra essa oferta, não contamina as próximas cores do modelo
      if(!/caixa\s*aberta/i.test(line)) headerCond=cond;
      // a cor da linha soma às pendentes (não escolhe uma ou outra): evita perder a cor
      // quando o preço anterior veio com erro de digitação (ex.: CELL CENTER "R$ 8.8650")
      const cols=[...pendingColors];
      for(const cc of colsLine) if(cc && !cols.includes(cc)) cols.push(cc);
      if(!cols.length) cols.push(null);
      // capacidade na linha do preço (ex.: "▪️ 256GB — R$ 4.100" sob "MacBook Pro M1"): vale pra essa oferta
      const sp=(!header.storage || !header.ram) ? parseSpecs(modelSrc) : {storage:null,ram:null};
      const stor=header.storage || sp.storage, ram=header.ram || sp.ram;
      for(const p of prices) for(const cc of cols) records.push({...header,price:p,store,contact,cond,storage:stor,ram,color:cc,raw:line.trim()});
      pendingColors=[];
    } else if(!prices.length && colsLine.length && header && !ehRodape && headerPrice!=null && headerPriceFromModel){
      prefixoAcessorio=null;
      for(const cc of colsLine) records.push({...header,price:headerPrice,store,contact,cond:lc||headerCond||'Lacrado',color:cc,raw:line.trim()});
    } else if(!prices.length && colsLine.length && header && !ehRodape){
      // cor sem preço na linha: vale pro preço da próxima linha (ex.: "🩵 TEAL" / "💙 ULTRAMARINE" / "R$ 4.350",
      // ou o formato do Gustavo: cor depois de um preço, com o preço dela na linha seguinte)
      for(const cc of colsLine) if(!pendingColors.includes(cc)) pendingColors.push(cc);
    } else if(!prices.length && lc && header){
      headerCond=lc;
    } else if(!prices.length && !model && !colsLine.length && header){
      // linha só com especificação (ex.: "6C CPU/5C GPU/8GB/512GB 13\""): junta no header.
      // MAS se o header é iPhone e a linha tem tela de laptop/tablet (13"+) ou RAM,
      // não é especificação do iPhone — é outro produto. Não junta (e não zera o
      // header aqui: a linha sem preço não é oferta, só não contamina o iPhone).
      if(ehIphoneHeader(header) && temTelaOuRam(line)){ continue; }
      const sp3=parseSpecs(line);
      if(sp3.storage && !header.storage) header.storage=sp3.storage;
      if(sp3.ram && !header.ram) header.ram=sp3.ram;
      const sz3=parseSize(line);
      if(sz3 && !header.size) header.size=sz3;
    }
  }
  // Preço na linha do modelo + cores nas linhas seguintes (ex.: HM "IPHONE 18 PRO
  // 256GB 💰8.290" seguido de "🟣BORDO"): a linha do modelo cria um registro sem cor
  // E as linhas de cor criam os coloridos — o sem-cor é um duplicado espúrio.
  // Remove o sem-cor só quando existe um colorido idêntico (mesmo nome/armazenamento/
  // RAM/tela/preço/condição/marca). Produto sem cor de verdade (ex.: cabo, sem nenhuma
  // linha de cor) não tem irmão colorido e é mantido.
  const chave=r=>[r.name,r.storage||'',r.ram||'',r.size||'',r.price,r.cond,r.brand].join('|');
  const comCor=new Set();
  for(const r of records) if(r.color) comCor.add(chave(r));
  const semDup=records.filter(r=>r.color || !comCor.has(chave(r)));
  return validarRegistros(semDup);
}

function brl(v){ return 'R$ '+Number(v).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}); }
function titleCase(s){ return s.replace(/\b([a-z])/g,(_,c)=>c.toUpperCase())
  .replace(/\bGb\b/gi,'GB').replace(/\bTb\b/gi,'TB').replace(/Iphone/,'iPhone')
  .replace(/Ipad/,'iPad').replace(/Macbook/,'MacBook').replace(/Airpods/,'AirPods')
  .replace(/5g/i,'5G').replace(/Nfc/i,'NFC'); }
function formatarFone(c){
  const d=String(c||'').replace(/\D/g,'');
  if(!d) return '';
  if(d.startsWith('55') && (d.length===12||d.length===13)){
    const ddd=d.slice(2,4), resto=d.slice(4);
    return resto.length===9 ? `(${ddd}) ${resto.slice(0,5)}-${resto.slice(5)}` : `(${ddd}) ${resto.slice(0,4)}-${resto.slice(4)}`;
  }
  return '+'+d;
}
function storNum(s){ if(!s) return 0; const m=s.match(/(\d+)(TB|GB)/i); if(!m) return 0; return (+m[1])*(/tb/i.test(m[2])?1024:1); }
function modeloNum(name){ const m=String(name).match(/iphone\s+(1[1-8])/); return m?+m[1]:99; }
function varianteRank(name){
  const n=' '+String(name).toLowerCase()+' ';
  if(/pro max/.test(n)) return 5;
  if(/\bpro\b/.test(n)) return 4;
  if(/\bplus\b/.test(n)) return 2;
  if(/\bmini\b/.test(n)) return 3;
  if(/\bair\b/.test(n)) return 1;
  if(/16e/.test(n)) return 6;
  return 0;
}
function ordenarGrupos(a,b){
  return modeloNum(a.name)-modeloNum(b.name) || varianteRank(a.name)-varianteRank(b.name)
    || a.name.localeCompare(b.name) || storNum(a.storage)-storNum(b.storage);
}

// lojas: objeto {chave: {store, contact, text}} ou array [{store, contact, text}]
// agrupa os iPhones lacrados por modelo+armazenamento (base da Lista 1, da Lista 2 e dos alertas)
function gruposIphone(lojas){
  const lista=Array.isArray(lojas) ? lojas : Object.values(lojas||{});
  let recs=[];
  for(const l of lista) recs.push(...parseLoja(l.text, l.store, l.contact));
  // só iPhone lacrado
  recs=recs.filter(r=>r.brand==='iphone' && r.cond==='Lacrado');
  if(!recs.length) return null;
  const map=new Map();
  for(const r of recs){
    const k=r.name+' | '+(r.storage||'?');
    if(!map.has(k)) map.set(k,[]);
    map.get(k).push(r);
  }
  return [...map.entries()].map(([k,rs])=>{
    rs.sort((a,b)=>a.price-b.price);
    return {key:k, name:rs[0].name, storage:rs[0].storage, offers:rs, min:rs[0].price};
  }).sort(ordenarGrupos);
}
// menor preço por modelo+armazenamento+cor (mesma base da Lista 1) — usado p/ alertas de mudança de preço
export function menoresPrecos(lojas){
  const grupos=gruposIphone(lojas);
  if(!grupos) return [];
  const out=[];
  for(const g of grupos){
    const porCor=new Map();
    for(const o of g.offers){
      const cor=o.color||'';
      if(!porCor.has(cor) || o.price<porCor.get(cor).price || (o.price===porCor.get(cor).price && o.contact && !porCor.get(cor).contact)) porCor.set(cor,o);
    }
    const cores=[...porCor.entries()].sort((a,b)=>a[1].price-b[1].price);
    const comCor=cores.filter(([cor])=>cor);
    const titulo=(cor)=> (titleCase(g.name)+' '+(g.storage||'')+' '+cor).replace(/\s+/g,' ').trim();
    if(comCor.length){
      for(const [cor,o] of comCor)
        out.push({titulo:titulo(cor), nome:titleCase(g.name), storage:g.storage||'', cor, preco:o.price, loja:o.store||'', contact:o.contact||''});
    } else {
      const o=cores[0][1];
      out.push({titulo:titulo(''), nome:titleCase(g.name), storage:g.storage||'', cor:'', preco:o.price, loja:o.store||'', contact:o.contact||''});
    }
  }
  return out;
}
// ---------- MESCLAGEM DE LISTAS (a lista nova NÃO apaga a antiga) ----------
// Regra do Walter (09/12/2026): quando uma loja posta uma lista nova, os produtos
// da lista antiga NÃO somem. O preço novo atualiza o produto (mesmo modelo/cor/
// condição) e os produtos que não aparecem na lista nova continuam no site.
// Só o preço muda; nada some. Antes o bot trocava o texto inteiro da loja e a
// lista de drones da Pro Phone apagou os relógios Garmin/Xiaomi dela.
function chaveRegistro(r){
  return [r.brand||'', r.name||'', r.storage||'', r.ram||'', r.size||'', r.variant||'', r.cond||'', r.color||''].join('|');
}
function serializarRegistro(r){
  // Uma linha por oferta, num formato que o parseLoja lê de volta igual.
  // Tudo que define o modelo fica ANTES do preço; cor e condição também.
  const partes=[];
  if(r.name) partes.push(r.name);
  if(r.storage) partes.push(r.storage);
  if(r.ram) partes.push(r.ram+' RAM');
  if(r.size) partes.push(r.size);
  if(r.variant) partes.push(r.variant);
  if(r.color) partes.push(r.color);
  if(r.cond) partes.push(r.cond);
  partes.push('R$ '+r.price);
  return partes.join(' ');
}
export function mesclarListas(textoAntigo, textoNovo, store, contact){
  const antigos=textoAntigo?parseLoja(textoAntigo, store, contact):[];
  const novos=textoNovo?parseLoja(textoNovo, store, contact):[];
  // mesmo produto 2x na mesma lista (a loja repete o item com preços diferentes):
  // vale o menor preço dele, pra não perder a oferta mais barata.
  const condensar=(lista)=>{
    const m=new Map();
    for(const r of lista){
      const k=chaveRegistro(r);
      const v=m.get(k);
      if(!v) m.set(k, r);
      else if(r.price<v.price) v.price=r.price;
    }
    return m;
  };
  const mapa=condensar(antigos);
  const novosMap=condensar(novos);
  // A lista nova é a autoridade sobre a CONDIÇÃO do produto: se ela traz o mesmo
  // produto (modelo/armazenamento/RAM/tela/variante/cor) com outra condição e o
  // MESMO preço, o registro antigo era erro de classificação — o mesmo aparelho
  // lido errado (ex.: EMILIO, lista "CHEGUO SEMI NOVO" lida como Lacrado, R$
  // 2.750 nos dois). O antigo sai, o novo fica. Preço diferente = item diferente
  // (a loja tem os dois, ex.: lacrado R$ 3.200 e seminovo R$ 2.750), aí os dois
  // continuam, como manda a regra de nunca sumir lista.
  const chaveSemCond=(r)=>[r.brand||'',r.name||'',r.storage||'',r.ram||'',r.size||'',r.color||''].join('|'); // sem variante: gêmeo sem variante × E-Sim também é o mesmo aparelho (Prata Cell, 18/12/2026)
  for(const r of novosMap.values()){
    for(const [k, velho] of mapa){
      if(velho.cond!==r.cond && chaveSemCond(velho)===chaveSemCond(r) && velho.price===r.price && (!velho.variant || !r.variant || velho.variant===r.variant)) mapa.delete(k);
    }
  }
  for(const [k, r] of novosMap){
    const velho=mapa.get(k);
    if(velho){ velho.price=r.price; if(r.contact) velho.contact=r.contact; }
    else mapa.set(k, r);
  }
  return [...mapa.values()].map(serializarRegistro).join('\n');
}

export function gerarListas(lojas, margem=50){
  const grupos=gruposIphone(lojas);
  if(!grupos) return null;

  const agora=new Date();
  const data=agora.toLocaleDateString('pt-BR');
  const hora=agora.toTimeString().slice(0,5);

  // ---- Lista 1: interna, menor preço POR COR + loja + telefone ----
  // igual à Lista 2 (uma linha por cor), mas com a loja e o telefone de quem tem
  // aquela cor mais barata — e sem a margem (a margem é só pro cardápio do cliente)
  let l1=`📱 MENORES PREÇOS — IPHONES LACRADOS\n🗓️ ${data} — ${hora} • controle interno\n`;
  for(let gi=0; gi<grupos.length; gi++){
    const g=grupos[gi];
    if(gi>0) l1+='\n';   // linha em branco entre um modelo e outro (igual à Lista 2, pra facilitar a leitura)
    const porCor=new Map();
    for(const o of g.offers){
      const cor=o.color||'';
      if(!porCor.has(cor) || o.price<porCor.get(cor).price || (o.price===porCor.get(cor).price && o.contact && !porCor.get(cor).contact)) porCor.set(cor,o);
    }
    const cores=[...porCor.entries()].sort((a,b)=>a[1].price-b[1].price);
    const comCor=cores.filter(([cor])=>cor);
    const titulo=(cor)=> (titleCase(g.name)+' '+(g.storage||'')+' '+cor).replace(/\s+/g,' ').trim();
    if(comCor.length){
      for(const [cor,o] of comCor){
        const fone=formatarFone(o.contact);
        l1+=`\n• ${titulo(cor)} — ${brl(o.price)} — ${o.store||'—'}${fone?(' '+fone):''}`;
      }
    } else {
      const o=cores[0][1];
      const fone=formatarFone(o.contact);
      l1+=`\n• ${titulo('')} — ${brl(o.price)} — ${o.store||'—'}${fone?(' '+fone):''}`;
    }
  }

  // ---- Lista 2: cardápio p/ cliente, menor preço POR COR, +margem, sem loja ----
  let l2=`📱 IPHONES LACRADOS\n🗓️ ${data} — ${hora}\n`;
  for(const g of grupos){
    l2+=`\n*${titleCase(g.name)} ${g.storage||''}*\n`;
    const porCor=new Map();
    for(const o of g.offers){
      const cor=o.color||'';
      if(!porCor.has(cor) || o.price<porCor.get(cor).price) porCor.set(cor,o);
    }
    const cores=[...porCor.entries()].sort((a,b)=>a[1].price-b[1].price);
    const comCor=cores.filter(([cor])=>cor);
    if(comCor.length){
      // tem cor: o cardápio é por cor; a linha sem cor é só o preço do cabeçalho, não entra
      for(const [cor,o] of comCor) l2+=`• ${cor} — ${brl(o.price+margem)}\n`;
    } else {
      l2+=`• ${brl(cores[0][1].price+margem)}\n`;
    }
  }
  l2+=`\nConsulte a disponibilidade antes de fechar.`;

  return {lista1:l1, lista2:l2, modelos:grupos.length, ofertas:grupos.reduce((s,g)=>s+g.offers.length,0), geradoEm:new Date().toISOString()};
}
export { parseLoja, brl, formatarFone, serializarRegistro, validarRegistros };

// ---------- Listas de iPad / MacBook / Apple Watch (mesmo esquema do iPhone) ----------
// Só Lacrado, igual à lista de iPhone. Agrupa por produto + modelo + RAM + armazenamento
// + tela/tamanho (MacBook 13" e 15" são produtos diferentes; no Watch o tamanho já vem
// no nome, ex.: "watch s11 42"). Dentro do modelo, menor preço por cor.
function tipoOutro(r){
  if(r.brand==='ipad') return 'iPad';
  if(r.brand==='macbook') return 'MacBook';
  if(r.brand==='apple watch') return 'Apple Watch';
  if(String(r.name||'').startsWith('watch')) return 'Apple Watch';
  if(String(r.name||'').startsWith('apple watch')) return 'Apple Watch';
  return null;
}
function gruposOutros(lojas){
  const lista=Array.isArray(lojas) ? lojas : Object.values(lojas||{});
  let recs=[];
  for(const l of lista) recs.push(...parseLoja(l.text, l.store, l.contact));
  recs=recs.filter(r=>r.cond==='Lacrado' && tipoOutro(r));
  if(!recs.length) return null;
  const map=new Map();
  for(const r of recs){
    const tipo=tipoOutro(r);
    const k=tipo+' | '+r.name+' | '+(r.storage||'')+' | '+(r.ram||'')+' | '+(r.size||'');
    if(!map.has(k)) map.set(k,[]);
    map.get(k).push(r);
  }
  const ordemTipo={'iPad':0,'MacBook':1,'Apple Watch':2};
  return [...map.entries()].map(([k,rs])=>{
    rs.sort((a,b)=>a.price-b.price);
    const tipo=k.split(' | ')[0];
    return {key:k, tipo, name:rs[0].name, storage:rs[0].storage, ram:rs[0].ram, size:rs[0].size, offers:rs, min:rs[0].price};
  }).sort((a,b)=>(ordemTipo[a.tipo]-ordemTipo[b.tipo]) || a.name.localeCompare(b.name) || (a.storage||'').localeCompare(b.storage||'') || a.min-b.min);
}
// Título do modelo: nome + RAM + armazenamento + tela (só se a tela não estiver no nome).
function tituloOutro(g, cor){
  let t=titleCase(g.name);
  if(g.ram) t+=' '+g.ram;
  if(g.storage) t+=' '+g.storage;
  if(g.size){
    const num=String(g.size).replace(/[^0-9.]/g,'');
    if(num && !new RegExp('\\b'+num+'\\b').test(g.name)) t+=' '+g.size;
  }
  if(cor) t+=' '+cor;
  return t.replace(/\s+/g,' ').trim();
}
export function gerarListasOutros(lojas, margem=50){
  const grupos=gruposOutros(lojas);
  if(!grupos) return null;
  const agora=new Date();
  const data=agora.toLocaleDateString('pt-BR');
  const hora=agora.toTimeString().slice(0,5);
  const porCor=(g)=>{
    const m=new Map();
    for(const o of g.offers){
      const cor=o.color||'';
      if(!m.has(cor) || o.price<m.get(cor).price || (o.price===m.get(cor).price && o.contact && !m.get(cor).contact)) m.set(cor,o);
    }
    return [...m.entries()].sort((a,b)=>a[1].price-b[1].price);
  };
  const tipos=['iPad','MacBook','Apple Watch'];
  // ---- Lista interna: menor preço POR COR + loja + telefone, sem margem ----
  let l1=`💻 MENORES PREÇOS — IPAD, MACBOOK E APPLE WATCH\n🗓️ ${data} — ${hora} • controle interno\n`;
  for(const tipo of tipos){
    const gs=grupos.filter(g=>g.tipo===tipo);
    if(!gs.length) continue;
    l1+=`\n*${tipo==='Apple Watch'?'⌚':tipo==='MacBook'?'💻':'📱'} ${tipo}*\n`;
    for(let gi=0; gi<gs.length; gi++){
      const g=gs[gi];
      if(gi>0) l1+='\n';
      const cores=porCor(g);
      const comCor=cores.filter(([cor])=>cor);
      if(comCor.length){
        for(const [cor,o] of comCor){
          const fone=formatarFone(o.contact);
          l1+=`• ${tituloOutro(g, cor)} — ${brl(o.price)} — ${o.store||'—'}${fone?(' '+fone):''}\n`;
        }
      } else {
        const o=cores[0][1];
        const fone=formatarFone(o.contact);
        l1+=`• ${tituloOutro(g, '')} — ${brl(o.price)} — ${o.store||'—'}${fone?(' '+fone):''}\n`;
      }
    }
  }
  // ---- Lista p/ cliente: menor preço POR COR, +margem, sem loja ----
  let l2=`💻 IPAD, MACBOOK E APPLE WATCH\n🗓️ ${data} — ${hora}\n`;
  for(const tipo of tipos){
    const gs=grupos.filter(g=>g.tipo===tipo);
    if(!gs.length) continue;
    l2+=`\n*${tipo==='Apple Watch'?'⌚':tipo==='MacBook'?'💻':'📱'} ${tipo}*\n`;
    for(const g of gs){
      l2+=`\n*${tituloOutro(g, '')}*\n`;
      const cores=porCor(g).filter(([cor,o])=>true);
      const comCor=cores.filter(([cor])=>cor);
      if(comCor.length){
        for(const [cor,o] of comCor) l2+=`• ${cor} — ${brl(o.price+margem)}\n`;
      } else {
        l2+=`• ${brl(cores[0][1].price+margem)}\n`;
      }
    }
  }
  l2+=`\nConsulte a disponibilidade antes de fechar.`;
  return {lista1:l1, lista2:l2, modelos:grupos.length, ofertas:grupos.reduce((s,g)=>s+g.offers.length,0), geradoEm:new Date().toISOString()};
}
