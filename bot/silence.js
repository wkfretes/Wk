// silence.js — precisa ser o PRIMEIRO import do bot.js.
// Filtra no próprio fluxo de saída o ruído de descriptografia que a libsignal
// (usada pelo Baileys) joga no console ao tentar ler mensagens antigas/sem chave:
// "Bad MAC", "Failed to decrypt message with any known session...", etc.
// Esses erros NÃO impedem o bot de ler listas novas — são só barulho.
const RUIDO = /Bad ?MAC|Failed to decrypt|Session error|No session|No matching sessions|SenderKey|decryptWith|doDecrypt|queue_job\.js|session_cipher\.js|libsignal[\\/]src[\\/]crypto/i;

function filtrar(stream){
  const orig = stream.write.bind(stream);
  stream.write = (chunk, enc, cb)=>{
    try{
      const s = typeof chunk === 'string' ? chunk : chunk && chunk.toString();
      if(s && RUIDO.test(s)){
        const done = typeof enc === 'function' ? enc : (typeof cb === 'function' ? cb : null);
        if(done) done();
        return true;               // engole a linha, finge que escreveu
      }
    }catch{}
    return orig(chunk, enc, cb);
  };
}
filtrar(process.stdout);
filtrar(process.stderr);

process.on('unhandledRejection', (e)=>{ const s = String((e&&e.stack)||(e&&e.message)||e); if(RUIDO.test(s)) return; try{ process.stderr.write('aviso: '+s.slice(0,200)+'\n'); }catch{} });
process.on('uncaughtException',  (e)=>{ const s = String((e&&e.stack)||(e&&e.message)||e); if(RUIDO.test(s)) return; try{ process.stderr.write('erro: '+s.slice(0,240)+'\n'); }catch{} });
