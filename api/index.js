const https = require('https');
const fs = require('fs');
const path = require('path');
const { Redis } = require('@upstash/redis');

// Inicializar Redis (usa variáveis de ambiente do Vercel automaticamente)
let redis = null;
try {
  // Tentar diferentes prefixos de variáveis de ambiente
  const url = process.env.STORAGE_REST_API_URL || 
              process.env.KV_REST_API_URL || 
              process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.STORAGE_REST_API_TOKEN || 
                process.env.KV_REST_API_TOKEN || 
                process.env.UPSTASH_REDIS_REST_TOKEN;
  
  if (url && token) {
    redis = new Redis({ url, token });
    console.log('Redis conectado com sucesso');
  } else {
    console.warn('Variáveis de ambiente Redis não encontradas');
    console.warn('STORAGE_REST_API_URL:', !!process.env.STORAGE_REST_API_URL);
    console.warn('KV_REST_API_URL:', !!process.env.KV_REST_API_URL);
    console.warn('UPSTASH_REDIS_REST_URL:', !!process.env.UPSTASH_REDIS_REST_URL);
  }
} catch(e) {x
  console.warn('Redis não disponível:', e.message);
}

// Configuração: quantas notícias mostrar (0 = todas)
const LIMITE_NOTICIAS = 0; // Desativado - usar seleção do admin

// IDs das notícias selecionadas (deixe vazio para usar o Redis)
const NOTICIAS_SELECIONADAS = [];

// Notícias manuais (adicione aqui notícias personalizadas)
const NOTICIAS_MANUAIS = [];

function get(targetUrl, binary = false) {
  return new Promise((resolve, reject) => {
    const req = https.get(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120',
        'Accept': binary ? 'image/*' : 'text/html,application/xhtml+xml,*/*;q=0.8',
        'Accept-Language': 'pt-PT,pt;q=0.9',
      },
      timeout: 10000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const next = res.headers.location.startsWith('http') ? res.headers.location : 'https://mun-trofa.pt' + res.headers.location;
        return get(next, binary).then(resolve).catch(reject);
      }
      let data = binary ? [] : '';
      if (binary) {
        res.on('data', c => data.push(c));
        res.on('end', () => resolve({ body: Buffer.concat(data), headers: res.headers, status: res.statusCode }));
      } else {
        res.setEncoding('utf8');
        res.on('data', c => data += c);
        res.on('end', () => resolve({ body: data, headers: res.headers, status: res.statusCode }));
      }
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

async function getNoticias() {
  const todasNoticias = [];

  try {
    const todasPaginas = [];
    
    // Aumentar para 3 páginas para ter mais notícias
    for (let pagina = 1; pagina <= 3; pagina++) {
      try {
        const url = pagina === 1 ? 'https://mun-trofa.pt/noticias' : `https://mun-trofa.pt/noticias?page=${pagina}`;
        const { body: html } = await get(url);
        const linkRegex = /href="(\/\d{4,}\/[^"]+)"/g;
        let m;
        while ((m = linkRegex.exec(html)) !== null) {
          const full = 'https://mun-trofa.pt' + m[1];
          if (!todasPaginas.includes(full)) todasPaginas.push(full);
        }
      } catch(e) {
        console.warn('Erro página', pagina, e.message);
      }
    }

    // Aumentar para 25 links para ter mais notícias
    const links = todasPaginas.slice(0, 25);

    for (const link of links) {
      try {
        const { body: page } = await get(link);
        const tituloMatch = page.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
        let titulo = tituloMatch ? tituloMatch[1].replace(/<[^>]+>/g, '').trim() : null;
        if (titulo) titulo = titulo.replace(/&#\d+;/g, c => String.fromCharCode(parseInt(c.slice(2,-1))));

        const imgMatch = page.match(/src="([^"]*upload_files[^"?#]*)(?:[?#][^"]*)?"/);
        let imagem = null;
        if (imgMatch) {
          imagem = imgMatch[1].startsWith('http') ? imgMatch[1] : 'https://mun-trofa.pt' + imgMatch[1];
        }

        let data = null;
        
        // Método 1: Procurar pela data após a categoria [Categoria]  􏁳DD Mês, YYYY
        let dataMatch = page.match(/\[[^\]]+\][^<]*?(\d{1,2})\s+(janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro),?\s+(\d{4})/i);
        
        // Método 2: Procurar pela primeira data antes de "Última Atualização"
        if (!dataMatch) {
          const textoAntes = page.split('Última Atualização')[0];
          dataMatch = textoAntes.match(/(\d{1,2})\s+(janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro),?\s+(\d{4})/i);
        }
        
        // Método 3: Procurar por data no formato DD/MM/YYYY
        if (!dataMatch) {
          const textoAntes = page.split('Última Atualização')[0];
          const ddmmMatch = textoAntes.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
          if (ddmmMatch) {
            data = new Date(parseInt(ddmmMatch[3]), parseInt(ddmmMatch[2]) - 1, parseInt(ddmmMatch[1]));
          }
        }
        
        // Converter match de mês por extenso para Date
        if (dataMatch && dataMatch.length >= 4 && !data) {
          const meses = {janeiro:0,fevereiro:1,março:2,abril:3,maio:4,junho:5,julho:6,agosto:7,setembro:8,outubro:9,novembro:10,dezembro:11};
          data = new Date(parseInt(dataMatch[3]), meses[dataMatch[2].toLowerCase()], parseInt(dataMatch[1]));
        }
        
        // Método 4: Extrair do ID da URL (ex: /25695/ = notícia mais recente que /25634/)
        if (!data) {
          const urlIdMatch = link.match(/\/(\d{5,})\//);
          if (urlIdMatch) {
            const noticiaId = parseInt(urlIdMatch[1]);
            // Usar o ID para ordenação relativa, mas com datas realistas
            // Assumir que notícias começam em março de 2026 e há ~5 notícias por dia
            const dataBase = new Date(2026, 2, 1); // 1 de março de 2026
            const diasDesdeBase = Math.floor((noticiaId - 25600) / 5);
            data = new Date(dataBase.getTime() + (diasDesdeBase * 24 * 60 * 60 * 1000));
          }
        }
        
        // Método 5: Extrair ano do URL como último recurso
        if (!data) {
          const urlDateMatch = link.match(/\/(\d{4})\//);
          if (urlDateMatch) {
            data = new Date(parseInt(urlDateMatch[1]), 0, 1);
          }
        }

        if (titulo && titulo.length > 5 && imagem) {
          todasNoticias.push({ 
            id: Buffer.from(link).toString('base64'),
            titulo, 
            imagem, 
            fonte: 'Mun-Trofa', 
            data: data ? data.getTime() : Date.now(),
            link 
          });
        }
      } catch(e) {}
    }
  } catch(e) {
    console.warn('Erro Mun-Trofa:', e.message);
  }

  const vistos = new Set();
  const noticiasUnicas = [];
  for (const n of todasNoticias) {
    const tituloNorm = n.titulo.toLowerCase().trim();
    if (!vistos.has(tituloNorm)) {
      vistos.add(tituloNorm);
      noticiasUnicas.push(n);
    }
  }

  // Adicionar notícias manuais
  if (NOTICIAS_MANUAIS.length > 0) {
    noticiasUnicas.push(...NOTICIAS_MANUAIS);
  }
  
  // Tentar ler notícias manuais do Redis
  if (redis) {
    try {
      const manuais = await redis.get('noticias-manuais');
      if (manuais && Array.isArray(manuais)) {
        noticiasUnicas.push(...manuais);
      }
    } catch(e) {
      console.warn('Erro ao ler manuais do Redis:', e.message);
    }
  }
  
  noticiasUnicas.sort((a, b) => b.data - a.data);
  
  // Filtrar por selecionadas (se houver IDs específicos no código)
  if (NOTICIAS_SELECIONADAS.length > 0) {
    console.log('=== FILTRO POR IDs (código) ===');
    const filtradas = noticiasUnicas.filter(n => NOTICIAS_SELECIONADAS.includes(n.id));
    console.log('Notícias filtradas por ID:', filtradas.length);
    return filtradas;
  }
  
  // Tentar ler seleção do Redis
  if (redis) {
    try {
      const selecionadas = await redis.get('noticias-selecionadas');
      
      if (selecionadas && Array.isArray(selecionadas) && selecionadas.length > 0) {
        console.log('Selecionadas do Redis:', selecionadas.length, 'IDs');
        console.log('Total notícias disponíveis:', noticiasUnicas.length);
        
        // Filtrar apenas as notícias selecionadas (SEM auto-adicionar novas)
        const filtradas = noticiasUnicas.filter(n => selecionadas.includes(n.id));
        console.log('Notícias filtradas:', filtradas.length);
        
        // Retornar apenas as filtradas (mesmo que seja vazio)
        return filtradas;
      } else {
        // Se não há seleção, retornar vazio
        console.log('Nenhuma seleção no Redis, retornando vazio');
        return [];
      }
    } catch(e) {
      console.error('Erro ao ler selecionadas do Redis:', e.message);
      return [];
    }
  }
  
  // Se Redis não está disponível, retornar vazio
  console.warn('Redis não disponível, retornando vazio');
  return [];
}

let cache = null;
let cacheTime = 0;
const CACHE_DURATION = 10 * 60 * 1000; // 10 minutos

// Função para limpar o cache (será chamada quando houver atualização)
function clearCache() {
  cache = null;
  cacheTime = 0;
  console.log('Cache limpo');
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  
  const path = req.url.split('?')[0];

  if (path === '/' || path === '/index.html') {
    const html = `<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <meta http-equiv="Cache-Control" content="no-cache, no-store, must-revalidate"/>
  <meta http-equiv="Pragma" content="no-cache"/>
  <meta http-equiv="Expires" content="0"/>
  <title>Notícias da Trofa</title>
  <style>
    * { margin:0; padding:0; box-sizing:border-box; }
    body {
      background:#0a4864; color:#fff;
      font-family:'Segoe UI',sans-serif;
      height:100vh;
      width:100vw;
      display:flex; flex-direction:column;
      overflow:hidden;
      padding:0;
      margin:0;
    }
    header {
      position:absolute; top:20px; right:20px;
      background:transparent;
      z-index:10;
    }
    header img { width:200px; height:auto; object-fit:contain; }
    .card {
      position:absolute;
      top:0; left:0; right:0;
      bottom:0;
      opacity:0; transform:scale(0.97);
      transition:opacity 0.5s ease, transform 0.5s ease;
      display:flex;
      align-items:center;
      justify-content:center;
      background:#0a4864;
      overflow:hidden;
    }
    .card.visivel { opacity:1; transform:scale(1); }
    .card-content { width:100%; height:100%; display:flex; align-items:center; justify-content:center; }
    .card-content img { width:100%; height:100%; object-fit:contain; object-position:center; border-radius:0; display:block; box-shadow:none; background:transparent; }
    .card-content iframe { width:100%; height:100%; border:none; border-radius:0; display:block; }
    .card-content video { width:100%; height:100%; object-fit:contain; object-position:center; border-radius:0; display:block; background:transparent; }
    .sem-img { width:100%; height:300px; background:linear-gradient(135deg,#1e1e1e,#2a2a2a); border-radius:0; display:flex; align-items:center; justify-content:center; font-size:5rem; }
    .titulo { 
      position:absolute; 
      bottom:20px; 
      left:50%;
      transform:translateX(-50%);
      font-size:1.25rem; 
      font-weight:700; 
      line-height:1.4; 
      max-width:90%;
      padding:15px 30px; 
      z-index:10; 
      text-align:center;
      background:transparent;
      display:flex;
      align-items:center;
      justify-content:center;
      color:#fff;
      text-shadow:2px 2px 4px rgba(0,0,0,0.8);
    }
    .previews { position:fixed; right:5%; top:170px; width:230px; display:none; flex-direction:column; gap:12px; z-index:10; }
    .preview-item { width:100%; height:135px; overflow:hidden; border-radius:5px; border:2px solid rgba(255,255,255,0.3); cursor:pointer; transition:transform 0.3s ease, border-color 0.3s ease; background:#0a4864; }
    .preview-item:hover { transform:scale(1.05); border-color:rgba(255,255,255,0.6); }
    .preview-item img { width:100%; height:100%; object-fit:cover; display:block; }
    .barra { position:fixed; bottom:0; left:0; height:4px; background:#0a4864; width:0%; z-index:5; }
    .num { position:fixed; bottom:10px; right:16px; font-size:0.72rem; color:#555; z-index:15; }
    .msg { font-size:1rem; color:#888; animation:pulse 1.5s infinite; }
    @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.3} }
    @media (min-width: 1024px) and (max-width: 1200px) {
      .titulo { font-size:1.1rem; padding:12px 25px; }
      header img { width:170px; }
    }
    @media (min-width: 769px) and (max-width: 1023px) {
      .titulo { font-size:1rem; padding:12px 25px; }
      header img { width:160px; }
    }
    @media (max-width: 768px) {
      .titulo { font-size:0.9rem; padding:10px 20px; bottom:15px; }
      header { top:15px; right:15px; }
      header img { width:120px; }
    }
  </style>
</head>
<body>
<div class="card" id="card">
  <header>
    <img src="/api/logo?v=2" alt="Trofa">
  </header>
  <div class="card-content" id="cardContent">
    <p class="msg">A carregar notícias...</p>
  </div>
</div>
<div class="titulo" id="titulo"></div>
<div class="barra" id="barra"></div>
<div class="num" id="num"></div>

<script>
const INTERVALO = 10000;
const AUTO_REFRESH_INTERVAL = 2 * 1000; // 2 segundos
let noticias = [], idx = 0;
let lastNewsCount = 0;
let lastUpdateCheck = 0;
let lastNewsIds = [];

async function verificarAtualizacoes() {
  try {
    // Verificar apenas o timestamp de atualização do admin
    const resUpdate = await fetch('/api/last-update?t=' + Date.now());
    if (resUpdate.ok) {
      const data = await resUpdate.json();
      if (data.timestamp && data.timestamp > lastUpdateCheck) {
        console.log('Atualização detectada, recarregando...');
        // Forçar reload completo sem cache
        window.location.href = window.location.href.split('?')[0] + '?v=' + Date.now();
      }
    }
  } catch(e) {
    console.error('Erro ao verificar atualizações:', e);
  }
}

async function iniciar() {
  try {
    console.log('Carregando notícias...');
    const res = await fetch('/api/noticias?t=' + Date.now());
    
    if (!res.ok) {
      throw new Error('Erro ao carregar notícias (HTTP ' + res.status + ')');
    }
    
    noticias = await res.json();
    console.log('Notícias carregadas:', noticias.length);
    
    if (!noticias.length) {
      document.getElementById('card').innerHTML = '<p style="color:#f39c12;font-size:1.2rem">Nenhuma notícia disponível.<br><br>Vá ao <a href="/admin" style="color:#fff">admin</a> para selecionar notícias.</p>';
      // Tentar novamente em 10 segundos
      setTimeout(() => location.reload(), 10000);
      return;
    }
    
    lastNewsCount = noticias.length;
    
    // Obter timestamp da última atualização
    const resUpdate = await fetch('/api/last-update?t=' + Date.now());
    if (resUpdate.ok) {
      const data = await resUpdate.json();
      lastUpdateCheck = data.timestamp || 0;
      console.log('Timestamp de atualização:', lastUpdateCheck);
    }
    
    // PRÉ-CARREGAR todas as imagens antes de iniciar o slideshow
    console.log('Pré-carregando imagens...');
    const imagensParaCarregar = noticias
      .filter(n => n.imagem && n.tipo !== 'video')
      .map(n => n.imagem);
    
    await Promise.all(imagensParaCarregar.map(src => {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve();
        img.onerror = () => resolve(); // Continuar mesmo se falhar
        img.src = src;
      });
    }));
    
    console.log('Imagens pré-carregadas, iniciando slideshow');
    mostrar();
    animarBarra();
    setInterval(() => { idx = (idx+1) % noticias.length; mostrar(); animarBarra(); }, INTERVALO);
    
    // Verificar atualizações periodicamente
    setInterval(verificarAtualizacoes, AUTO_REFRESH_INTERVAL);
  } catch(e) {
    console.error('Erro:', e);
    document.getElementById('card').innerHTML = \`<p style="color:#c0392b;font-size:1rem">Erro: \${e.message}<br><br>Recarregando em 10 segundos...</p>\`;
    setTimeout(() => location.reload(), 10000);
  }
}

function mostrar() {
  const n = noticias[idx];
  const cardContent = document.getElementById('cardContent');
  const card = document.getElementById('card');
  const titulo = document.getElementById('titulo');
  
  card.classList.remove('visivel');
  setTimeout(() => {
    // Verificar se é vídeo
    if (n.tipo === 'video' && n.videoUrl) {
      let videoHTML = '';
      
      // YouTube
      if (n.videoUrl.includes('youtube.com') || n.videoUrl.includes('youtu.be')) {
        const videoIdMatch = n.videoUrl.match(/(?:youtube\\.com\\/watch\\?v=|youtu\\.be\\/)([^&]+)/);
        const videoId = videoIdMatch ? videoIdMatch[1] : null;
        if (videoId) {
          videoHTML = '<iframe width="100%" height="750" src="https://www.youtube.com/embed/' + videoId + '?autoplay=1&mute=1&loop=1&playlist=' + videoId + '" frameborder="0" allow="autoplay; encrypted-media" allowfullscreen style="border-radius:0;"></iframe>';
        }
      }
      // Vimeo
      else if (n.videoUrl.includes('vimeo.com')) {
        const videoIdMatch = n.videoUrl.match(/vimeo\\.com\\/(\\d+)/);
        const videoId = videoIdMatch ? videoIdMatch[1] : null;
        if (videoId) {
          videoHTML = '<iframe width="100%" height="750" src="https://player.vimeo.com/video/' + videoId + '?autoplay=1&muted=1&loop=1" frameborder="0" allow="autoplay; fullscreen" allowfullscreen style="border-radius:0;"></iframe>';
        }
      }
      // MP4 ou outro vídeo direto
      else if (n.videoUrl.endsWith('.mp4') || n.videoUrl.endsWith('.webm') || n.videoUrl.endsWith('.ogg')) {
        videoHTML = '<video width="100%" height="750" autoplay muted loop style="border-radius:0; object-fit:contain;"><source src="' + n.videoUrl + '" type="video/mp4">Seu navegador não suporta vídeo.</video>';
      }
      
      cardContent.innerHTML = videoHTML || '<div class="sem-img">📹</div>';
    }
    // Imagem normal
    else if (n.imagem) {
      cardContent.innerHTML = \`<img src="\${n.imagem}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'sem-img',textContent:'📰'}))">\`;
    }
    // Sem mídia
    else {
      cardContent.innerHTML = \`<div class="sem-img">📰</div>\`;
    }
    
    // Aplicar customizações de título
    if (n.ocultarTitulo) {
      titulo.style.display = 'none';
    } else {
      titulo.style.display = 'flex';
      titulo.textContent = n.tituloCustom || n.titulo;
    }
    
    document.getElementById('num').textContent = \`\${idx+1} / \${noticias.length}\`;
    
    card.classList.add('visivel');
  }, 300);
}

function animarBarra() {
  const b = document.getElementById('barra');
  b.style.transition = 'none'; b.style.width = '0%';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    b.style.transition = \`width \${INTERVALO}ms linear\`; b.style.width = '100%';
  }));
}

iniciar();
</script>
</body>
</html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
    return res.status(200).send(html);
  }

  if (path === '/api/noticias') {
    try {
      // SEMPRE verificar Redis primeiro - não usar cache local se houver mudanças
      let forceRefresh = false;
      let lastUpdate = 0;
      
      if (redis) {
        try {
          lastUpdate = await redis.get('last-update') || 0;
          const cacheTimestamp = await redis.get('cache-timestamp') || 0;
          
          // Se houve atualização depois do último cache, forçar refresh
          if (lastUpdate > cacheTimestamp) {
            forceRefresh = true;
            console.log('Atualização detectada, limpando cache');
          }
        } catch(e) {
          console.warn('Erro ao verificar last-update:', e.message);
        }
      }
      
      // Usar cache APENAS se válido e não houver atualização
      if (!forceRefresh && cache && Date.now() - cacheTime < CACHE_DURATION) {
        console.log('Usando cache local');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        return res.status(200).json(cache);
      }
      
      // Buscar notícias frescas
      console.log('Buscando notícias frescas do Redis');
      cache = await getNoticias();
      
      // Aplicar customizações
      if (redis) {
        try {
          const customizacoes = await redis.get('noticias-customizacoes') || {};
          cache = cache.map(noticia => {
            const custom = customizacoes[noticia.id];
            if (custom) {
              return {
                ...noticia,
                ocultarTitulo: custom.ocultarTitulo || false,
                tituloCustom: custom.tituloCustom || null
              };
            }
            return noticia;
          });
        } catch(e) {
          console.warn('Erro ao aplicar customizações:', e.message);
        }
      }
      
      cacheTime = Date.now();
      
      // Salvar timestamp do cache no Redis
      if (redis) {
        try {
          await redis.set('cache-timestamp', Date.now());
        } catch(e) {}
      }
      
      console.log('Total notícias retornadas:', cache.length);
      
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      return res.status(200).json(cache);
    } catch(e) {
      console.error('Erro ao buscar notícias:', e);
      return res.status(500).json([]);
    }
  }

  if (path === '/api/logo') {
    try {
      const logoUrl = 'https://mun-trofa.pt/images/svg/logo_branco.svg';
      const { body } = await get(logoUrl, true);
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.status(200).send(body);
    } catch(e) {
      return res.status(404).send('Logo not found');
    }
  }

  if (path === '/api/weather') {
    try {
      const weatherUrl = 'https://api.open-meteo.com/v1/forecast?latitude=41.34&longitude=-8.56&current_weather=true';
      const { body } = await get(weatherUrl);
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=600');
      return res.status(200).send(body);
    } catch(e) {
      return res.status(500).json({ error: 'Weather unavailable' });
    }
  }

  if (path === '/api/last-update') {
    try {
      if (redis) {
        const timestamp = await redis.get('last-update');
        return res.status(200).json({ timestamp: timestamp || 0 });
      }
      return res.status(200).json({ timestamp: 0 });
    } catch(e) {
      return res.status(200).json({ timestamp: 0 });
    }
  }

  if (path === '/api/debug') {
    try {
      const noticias = await getNoticias();
      const debug = {
        total: noticias.length,
        noticias: noticias.map(n => ({ id: n.id, titulo: n.titulo.substring(0, 50) })),
        constanteSelecionadas: NOTICIAS_SELECIONADAS,
        constanteManuais: NOTICIAS_MANUAIS,
        dirname: __dirname,
        cwd: process.cwd()
      };
      
      return res.status(200).json(debug);
    } catch(e) {
      return res.status(500).json({ error: e.message, stack: e.stack });
    }
  }

  if (path === '/api/debug') {
    try {
      const noticias = await getNoticias();
      
      let selecionadas = null;
      let manuais = null;
      let lastUpdate = null;
      
      if (redis) {
        selecionadas = await redis.get('noticias-selecionadas');
        manuais = await redis.get('noticias-manuais');
        lastUpdate = await redis.get('last-update');
      }
      
      const debug = {
        total: noticias.length,
        redisConnected: !!redis,
        selecionadas: selecionadas,
        selecionadasCount: selecionadas ? selecionadas.length : 0,
        manuais: manuais,
        manuaisCount: manuais ? manuais.length : 0,
        lastUpdate: lastUpdate,
        noticias: noticias.map(n => ({ 
          id: n.id.substring(0, 50), 
          titulo: n.titulo.substring(0, 60),
          manual: n.manual || false
        })),
        envVars: {
          STORAGE_REST_API_URL: !!process.env.STORAGE_REST_API_URL,
          KV_REST_API_URL: !!process.env.KV_REST_API_URL,
          UPSTASH_REDIS_REST_URL: !!process.env.UPSTASH_REDIS_REST_URL,
        }
      };
      
      return res.status(200).json(debug);
    } catch(e) {
      return res.status(500).json({ error: e.message, stack: e.stack });
    }
  }

  res.status(404).send('Not found');
};