const https = require('https');
const fs = require('fs');
const path = require('path');
const { Redis } = require('@upstash/redis');

// Inicializar Redis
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
  }
} catch(e) {
  console.warn('Redis não disponível:', e.message);
}

function get(targetUrl) {
  return new Promise((resolve, reject) => {
    const req = https.get(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120',
        'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8',
        'Accept-Language': 'pt-PT,pt;q=0.9',
      },
      timeout: 10000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const next = res.headers.location.startsWith('http') ? res.headers.location : 'https://mun-trofa.pt' + res.headers.location;
        return get(next).then(resolve).catch(reject);
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => data += c);
      res.on('end', () => resolve({ body: data, headers: res.headers, status: res.statusCode }));
    });
    req.on('error', reject);
    
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

async function getNoticias() {
  const todasNoticias = [];

  try {
    const todasPaginas = [];
    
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
        // Procurar pela data que aparece logo após o título e categoria
        // Padrão: [Categoria]  􏁳DD Mês, YYYY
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

  noticiasUnicas.sort((a, b) => b.data - a.data);
  
  return noticiasUnicas;
}

const ADMIN_PASSWORD = 'Tr0fa2026'; // Altere esta password

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const path = req.url.split('?')[0];

  // Página de admin
  if (path === '/admin' || path === '/admin/') {
    const html = `<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>Admin - Notícias da Trofa</title>
  <style>
    * { margin:0; padding:0; box-sizing:border-box; }
    body { background:#0a4864; color:#fff; font-family:'Segoe UI',sans-serif; padding:20px; }
    .container { max-width:1200px; margin:0 auto; }
    h1 { margin-bottom:30px; text-align:center; }
    .login { max-width:400px; margin:100px auto; background:rgba(255,255,255,0.1); padding:40px; border-radius:12px; }
    .login input { width:100%; padding:12px; margin:10px 0; border:none; border-radius:6px; font-size:1rem; }
    .login button { width:100%; padding:12px; background:#28a745; color:#fff; border:none; border-radius:6px; font-size:1rem; cursor:pointer; margin-top:10px; }
    .login button:hover { background:#218838; }
    .news-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); gap:20px; margin-top:20px; }
    .news-item { background:rgba(255,255,255,0.1); border-radius:12px; padding:15px; cursor:pointer; transition:all 0.3s; border:3px solid transparent; position:relative; }
    .news-item:hover { background:rgba(255,255,255,0.15); }
    .news-item.selected { border-color:#28a745; background:rgba(40,167,69,0.2); }
    .news-item img { width:100%; height:180px; object-fit:cover; border-radius:8px; margin-bottom:10px; }
    .news-item h3 { font-size:1rem; line-height:1.4; margin-bottom:10px; }
    .news-item .date { font-size:0.85rem; opacity:0.7; }
    .news-item .badge { position:absolute; top:10px; right:10px; background:#007bff; color:#fff; padding:4px 8px; border-radius:4px; font-size:0.75rem; font-weight:600; }
    .news-item .delete-btn { position:absolute; top:10px; left:10px; background:#dc3545; color:#fff; border:none; width:30px; height:30px; border-radius:50%; cursor:pointer; font-size:1.2rem; display:none; z-index:10; }
    .news-item .edit-btn { position:absolute; top:10px; left:50px; background:#ffc107; color:#000; border:none; width:30px; height:30px; border-radius:50%; cursor:pointer; font-size:1rem; display:none; z-index:10; }
    .news-item:hover .delete-btn { display:block; }
    .news-item:hover .edit-btn { display:block; }
    .news-item .delete-btn:hover { background:#c82333; }
    .news-item .edit-btn:hover { background:#e0a800; }
    .actions { position:fixed; bottom:20px; right:20px; display:flex; gap:10px; }
    .actions button { padding:15px 30px; border:none; border-radius:8px; font-size:1rem; cursor:pointer; font-weight:600; }
    .btn-save { background:#28a745; color:#fff; }
    .btn-save:hover { background:#218838; }
    .btn-cancel { background:#dc3545; color:#fff; }
    .btn-cancel:hover { background:#c82333; }
    .btn-add { position:fixed; top:20px; right:20px; padding:15px 30px; background:#007bff; color:#fff; border:none; border-radius:8px; font-size:1rem; cursor:pointer; font-weight:600; z-index:100; }
    .btn-add:hover { background:#0056b3; }
    .modal { display:none; position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.8); z-index:1000; align-items:center; justify-content:center; }
    .modal.show { display:flex; }
    .modal-content { background:#0a4864; padding:30px; border-radius:12px; max-width:600px; width:90%; max-height:90vh; overflow-y:auto; }
    .modal-content h2 { margin-bottom:20px; }
    .form-group { margin-bottom:20px; }
    .form-group label { display:block; margin-bottom:8px; font-weight:600; }
    .form-group input, .form-group textarea { width:100%; padding:12px; border:1px solid rgba(255,255,255,0.3); border-radius:6px; font-size:1rem; background:rgba(255,255,255,0.1); color:#fff; }
    .form-group textarea { min-height:100px; resize:vertical; }
    .form-actions { display:flex; gap:10px; justify-content:flex-end; margin-top:20px; }
    .form-actions button { padding:12px 24px; border:none; border-radius:6px; font-size:1rem; cursor:pointer; font-weight:600; }
    .btn-submit { background:#28a745; color:#fff; }
    .btn-submit:hover { background:#218838; }
    .btn-close { background:#6c757d; color:#fff; }
    .btn-close:hover { background:#5a6268; }
    .loading { text-align:center; padding:50px; font-size:1.2rem; }
    .counter { text-align:center; margin:20px 0; font-size:1.2rem; font-weight:600; }
  </style>
</head>
<body>
  <div class="container">
    <div id="loginForm" class="login">
      <h1>🔐 Admin Login</h1>
      <input type="password" id="password" placeholder="Password" />
      <button onclick="login()">Entrar</button>
      <p id="error" style="color:#dc3545;margin-top:10px;display:none;">Password incorreta!</p>
    </div>
    <div id="adminPanel" style="display:none;">
      <h1>📰 Selecionar Notícias</h1>
      <button class="btn-add" onclick="abrirModal()">➕ Adicionar Notícia Manual</button>
      <div class="counter">
        <span id="selectedCount">0</span> notícias selecionadas
      </div>
      <div style="text-align:center; margin:20px 0; display:flex; gap:10px; justify-content:center;">
        <button onclick="selecionarTodas()" style="padding:12px 24px; background:#007bff; color:#fff; border:none; border-radius:6px; cursor:pointer; font-size:1rem; font-weight:600;">✓ Selecionar Todas</button>
        <button onclick="desselecionarTodas()" style="padding:12px 24px; background:#6c757d; color:#fff; border:none; border-radius:6px; cursor:pointer; font-size:1rem; font-weight:600;">✗ Desselecionar Todas</button>
        <button onclick="limparInvalidas()" style="padding:12px 24px; background:#dc3545; color:#fff; border:none; border-radius:6px; cursor:pointer; font-size:1rem; font-weight:600;">🗑️ Limpar Inválidas</button>
      </div>
      <div class="loading" id="loading">A carregar notícias...</div>
      <div class="news-grid" id="newsGrid"></div>
      <div class="actions">
        <button class="btn-cancel" onclick="cancelar()">Cancelar</button>
        <button class="btn-save" onclick="guardar()">Guardar Seleção</button>
        <button class="btn-save" onclick="forcarAtualizacao()" style="background:#17a2b8;">🔄 Forçar Atualização do Site</button>
      </div>
    </div>

    <!-- Modal para editar notícia -->
    <div id="modalEdit" class="modal">
      <div class="modal-content">
        <h2>✏️ Editar Notícia</h2>
        <form id="formEditar" onsubmit="salvarEdicao(event)">
          <input type="hidden" id="editId" />
          <div class="form-group">
            <label>Título Original</label>
            <input type="text" id="editTituloOriginal" disabled style="opacity:0.6;" />
          </div>
          <div class="form-group">
            <label style="display:flex;align-items:center;gap:10px;">
              <input type="checkbox" id="editOcultarTitulo" style="width:auto;" />
              <span>Ocultar título no site</span>
            </label>
          </div>
          <div class="form-group" id="editTituloCustomGroup">
            <label style="display:flex;align-items:center;gap:10px;">
              <input type="checkbox" id="editUsarTituloCustom" style="width:auto;" onchange="toggleTituloCustom()" />
              <span>Usar título personalizado</span>
            </label>
            <input type="text" id="editTituloCustom" placeholder="Digite o título personalizado" style="margin-top:10px;display:none;" />
          </div>
          <div class="form-actions">
            <button type="button" class="btn-close" onclick="fecharModalEdit()">Cancelar</button>
            <button type="submit" class="btn-submit">Guardar</button>
          </div>
        </form>
      </div>
    </div>

    <!-- Modal para adicionar notícia -->
    <div id="modalAdd" class="modal">
      <div class="modal-content">
        <h2>➕ Adicionar Notícia Manual</h2>
        <form id="formNoticia" onsubmit="adicionarNoticia(event)">
          <div class="form-group">
            <label>Título *</label>
            <input type="text" id="titulo" required />
          </div>
          <div class="form-group">
            <label>Tipo de Mídia *</label>
            <div style="margin-bottom:10px;">
              <input type="radio" name="mediaTipo" value="imagem" id="tipoImagem" checked onchange="toggleMediaTipo()" />
              <label for="tipoImagem" style="display:inline;margin-left:5px;font-weight:normal;">Imagem</label>
              <input type="radio" name="mediaTipo" value="video" id="tipoVideo" style="margin-left:20px;" onchange="toggleMediaTipo()" />
              <label for="tipoVideo" style="display:inline;margin-left:5px;font-weight:normal;">Vídeo (YouTube/Vimeo/MP4)</label>
            </div>
          </div>
          <div class="form-group" id="imagemGroup">
            <label>Imagem *</label>
            <div style="margin-bottom:10px;">
              <input type="radio" name="imagemTipo" value="url" id="tipoUrl" checked onchange="toggleImagemTipo()" />
              <label for="tipoUrl" style="display:inline;margin-left:5px;font-weight:normal;">URL da imagem</label>
              <input type="radio" name="imagemTipo" value="upload" id="tipoUpload" style="margin-left:20px;" onchange="toggleImagemTipo()" />
              <label for="tipoUpload" style="display:inline;margin-left:5px;font-weight:normal;">Upload do computador</label>
            </div>
            <input type="url" id="imagem" placeholder="https://..." style="display:block;" />
            <input type="file" id="imagemFile" accept="image/*" style="display:none;" />
            <div id="previewContainer" style="margin-top:10px;display:none;">
              <img id="preview" style="max-width:100%;max-height:200px;border-radius:8px;" />
            </div>
          </div>
          <div class="form-group" id="videoGroup" style="display:none;">
            <label>URL do Vídeo *</label>
            <div style="margin-bottom:10px;">
              <input type="radio" name="videoTipo" value="url" id="videoTipoUrl" checked onchange="toggleVideoTipo()" />
              <label for="videoTipoUrl" style="display:inline;margin-left:5px;font-weight:normal;">URL do vídeo (YouTube/Vimeo/MP4)</label>
              <input type="radio" name="videoTipo" value="upload" id="videoTipoUpload" style="margin-left:20px;" onchange="toggleVideoTipo()" />
              <label for="videoTipoUpload" style="display:inline;margin-left:5px;font-weight:normal;">Upload do computador (MP4)</label>
            </div>
            <input type="url" id="videoUrl" placeholder="https://youtube.com/watch?v=... ou https://vimeo.com/... ou URL do MP4" style="display:block;" />
            <input type="file" id="videoFile" accept="video/mp4,video/webm" style="display:none;" />
            <small style="display:block;margin-top:5px;opacity:0.7;">Suporta: YouTube, Vimeo, ou link direto para MP4. Upload: máx 50MB</small>
          </div>
          <div class="form-group">
            <label>Data (opcional)</label>
            <input type="date" id="data" />
          </div>
          <div class="form-actions">
            <button type="button" class="btn-close" onclick="fecharModal()">Cancelar</button>
            <button type="submit" class="btn-submit">Adicionar</button>
          </div>
        </form>
      </div>
    </div>
  </div>

  <script>
    let noticias = [];
    let selecionadas = new Set();
    let customizacoes = {};

    function login() {
      const password = document.getElementById('password').value;
      if (password === '${ADMIN_PASSWORD}') {
        document.getElementById('loginForm').style.display = 'none';
        document.getElementById('adminPanel').style.display = 'block';
        carregarNoticias();
      } else {
        document.getElementById('error').style.display = 'block';
      }
    }

    async function carregarNoticias() {
      try {
        const res = await fetch('/admin/api/noticias');
        noticias = await res.json();
        
        const resSelec = await fetch('/admin/api/selecionadas');
        const selec = await resSelec.json();
        selecionadas = new Set(selec);
        
        // Carregar customizações
        const resCustom = await fetch('/admin/api/customizacoes');
        customizacoes = await resCustom.json();
        
        // Verificar se há IDs selecionados que não existem mais
        const idsDisponiveis = new Set(noticias.map(n => n.id));
        const idsFaltando = selec.filter(id => !idsDisponiveis.has(id));
        
        if (idsFaltando.length > 0) {
          console.warn('IDs selecionados mas não disponíveis:', idsFaltando.length);
          // Remover IDs que não existem mais
          idsFaltando.forEach(id => selecionadas.delete(id));
        }
        
        renderNoticias();
      } catch(e) {
        alert('Erro ao carregar notícias: ' + e.message);
      }
    }

    function renderNoticias() {
      const grid = document.getElementById('newsGrid');
      const loading = document.getElementById('loading');
      loading.style.display = 'none';
      
      grid.innerHTML = noticias.map(n => \`
        <div class="news-item \${selecionadas.has(n.id) ? 'selected' : ''}" onclick="toggle('\${n.id}')">
          <button class="edit-btn" onclick="event.stopPropagation(); editarNoticia('\${n.id}')" title="Editar notícia">✏️</button>
          \${n.manual ? \`
            <button class="delete-btn" onclick="event.stopPropagation(); eliminarNoticia('\${n.id}')" title="Eliminar notícia">×</button>
            <span class="badge">MANUAL</span>
          \` : ''}
          <img src="\${n.imagem}" alt="" />
          <h3>\${n.titulo}</h3>
          <div class="date">\${new Date(n.data).toLocaleDateString('pt-PT')}</div>
        </div>
      \`).join('');
      
      updateCounter();
    }

    function toggle(id) {
      if (selecionadas.has(id)) {
        selecionadas.delete(id);
      } else {
        selecionadas.add(id);
      }
      renderNoticias();
    }

    function updateCounter() {
      const idsDisponiveis = new Set(noticias.map(n => n.id));
      const selecionadasValidas = Array.from(selecionadas).filter(id => idsDisponiveis.has(id));
      const selecionadasInvalidas = selecionadas.size - selecionadasValidas.length;
      
      let texto = selecionadasValidas.length + ' notícias selecionadas';
      if (selecionadasInvalidas > 0) {
        texto += ' (' + selecionadasInvalidas + ' não disponíveis)';
      }
      
      document.getElementById('selectedCount').innerHTML = texto;
    }

    function selecionarTodas() {
      noticias.forEach(n => selecionadas.add(n.id));
      renderNoticias();
    }

    function desselecionarTodas() {
      selecionadas.clear();
      renderNoticias();
    }

    function limparInvalidas() {
      const idsDisponiveis = new Set(noticias.map(n => n.id));
      const antes = selecionadas.size;
      
      // Remover IDs que não existem mais
      selecionadas.forEach(id => {
        if (!idsDisponiveis.has(id)) {
          selecionadas.delete(id);
        }
      });
      
      const removidos = antes - selecionadas.size;
      if (removidos > 0) {
        alert('Removidas ' + removidos + ' seleções inválidas');
        renderNoticias();
      } else {
        alert('Não há seleções inválidas');
      }
    }

    async function eliminarNoticia(id) {
      if (!confirm('Tem certeza que deseja eliminar esta notícia manual?')) {
        return;
      }
      
      try {
        const res = await fetch('/admin/api/eliminar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id })
        });
        
        if (res.ok) {
          // Remover da seleção local
          selecionadas.delete(id);
          
          // Guardar automaticamente a nova seleção
          await fetch('/admin/api/salvar', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: Array.from(selecionadas) })
          });
          
          alert('✅ Notícia eliminada com sucesso! O site irá atualizar automaticamente.');
          carregarNoticias();
        } else {
          alert('❌ Erro ao eliminar notícia');
        }
      } catch(e) {
        alert('❌ Erro: ' + e.message);
      }
    }

    async function guardar() {
      try {
        const res = await fetch('/admin/api/salvar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: Array.from(selecionadas) })
        });
        
        const result = await res.json();
        
        if (res.ok) {
          // Forçar atualização imediata do site
          await fetch('/admin/api/forcar-atualizacao', { method: 'POST' });
          
          alert('✅ Seleção guardada com sucesso!\\n\\n' + result.count + ' notícias selecionadas.\\n\\nO site irá atualizar em 2-7 segundos.');
          
          // Limpar cache do navegador
          if ('caches' in window) {
            caches.keys().then(names => {
              names.forEach(name => caches.delete(name));
            });
          }
        } else {
          alert('❌ Erro ao guardar: ' + (result.error || 'Erro desconhecido'));
        }
      } catch(e) {
        alert('❌ Erro: ' + e.message);
      }
    }

    function cancelar() {
      if (confirm('Descartar alterações?')) {
        carregarNoticias();
      }
    }

    async function forcarAtualizacao() {
      try {
        const res = await fetch('/admin/api/forcar-atualizacao', {
          method: 'POST'
        });
        
        if (res.ok) {
          alert('✅ Atualização forçada! O site irá recarregar em 5 segundos.');
        } else {
          alert('❌ Erro ao forçar atualização');
        }
      } catch(e) {
        alert('❌ Erro: ' + e.message);
      }
    }

    function abrirModal() {
      document.getElementById('modalAdd').classList.add('show');
    }

    function fecharModal() {
      document.getElementById('modalAdd').classList.remove('show');
      document.getElementById('formNoticia').reset();
      document.getElementById('previewContainer').style.display = 'none';
    }

    function editarNoticia(id) {
      const noticia = noticias.find(n => n.id === id);
      if (!noticia) return;
      
      const custom = customizacoes[id] || {};
      
      document.getElementById('editId').value = id;
      document.getElementById('editTituloOriginal').value = noticia.titulo;
      document.getElementById('editOcultarTitulo').checked = custom.ocultarTitulo || false;
      document.getElementById('editUsarTituloCustom').checked = custom.tituloCustom ? true : false;
      document.getElementById('editTituloCustom').value = custom.tituloCustom || '';
      document.getElementById('editTituloCustom').style.display = custom.tituloCustom ? 'block' : 'none';
      
      document.getElementById('modalEdit').classList.add('show');
    }

    function fecharModalEdit() {
      document.getElementById('modalEdit').classList.remove('show');
      document.getElementById('formEditar').reset();
    }

    function toggleTituloCustom() {
      const checked = document.getElementById('editUsarTituloCustom').checked;
      document.getElementById('editTituloCustom').style.display = checked ? 'block' : 'none';
      if (checked) {
        document.getElementById('editTituloCustom').focus();
      }
    }

    async function salvarEdicao(e) {
      e.preventDefault();
      
      const id = document.getElementById('editId').value;
      const ocultarTitulo = document.getElementById('editOcultarTitulo').checked;
      const usarTituloCustom = document.getElementById('editUsarTituloCustom').checked;
      const tituloCustom = usarTituloCustom ? document.getElementById('editTituloCustom').value : null;
      
      const custom = {
        ocultarTitulo,
        tituloCustom
      };
      
      try {
        const res = await fetch('/admin/api/customizar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, custom })
        });
        
        if (res.ok) {
          customizacoes[id] = custom;
          alert('✅ Customização guardada com sucesso!');
          fecharModalEdit();
          
          // Forçar atualização do site
          await fetch('/admin/api/forcar-atualizacao', { method: 'POST' });
        } else {
          alert('❌ Erro ao guardar customização');
        }
      } catch(e) {
        alert('❌ Erro: ' + e.message);
      }
    }

    function toggleMediaTipo() {
      const tipoImagem = document.getElementById('tipoImagem').checked;
      document.getElementById('imagemGroup').style.display = tipoImagem ? 'block' : 'none';
      document.getElementById('videoGroup').style.display = tipoImagem ? 'none' : 'block';
      
      if (tipoImagem) {
        document.getElementById('imagem').required = document.getElementById('tipoUrl').checked;
        document.getElementById('imagemFile').required = document.getElementById('tipoUpload').checked;
        document.getElementById('videoUrl').required = false;
        document.getElementById('videoFile').required = false;
      } else {
        document.getElementById('imagem').required = false;
        document.getElementById('imagemFile').required = false;
        document.getElementById('videoUrl').required = document.getElementById('videoTipoUrl').checked;
        document.getElementById('videoFile').required = document.getElementById('videoTipoUpload').checked;
      }
    }

    function toggleVideoTipo() {
      const tipoUrl = document.getElementById('videoTipoUrl').checked;
      document.getElementById('videoUrl').style.display = tipoUrl ? 'block' : 'none';
      document.getElementById('videoFile').style.display = tipoUrl ? 'none' : 'block';
      document.getElementById('videoUrl').required = tipoUrl;
      document.getElementById('videoFile').required = !tipoUrl;
    }

    function toggleImagemTipo() {
      const tipoUrl = document.getElementById('tipoUrl').checked;
      document.getElementById('imagem').style.display = tipoUrl ? 'block' : 'none';
      document.getElementById('imagemFile').style.display = tipoUrl ? 'none' : 'block';
      document.getElementById('imagem').required = tipoUrl;
      document.getElementById('imagemFile').required = !tipoUrl;
    }

    document.getElementById('imagemFile').addEventListener('change', function(e) {
      const file = e.target.files[0];
      if (file) {
        const reader = new FileReader();
        reader.onload = function(e) {
          document.getElementById('preview').src = e.target.result;
          document.getElementById('previewContainer').style.display = 'block';
        };
        reader.readAsDataURL(file);
      }
    });

    async function adicionarNoticia(e) {
      e.preventDefault();
      
      const titulo = document.getElementById('titulo').value;
      const dataInput = document.getElementById('data').value;
      const data = dataInput ? new Date(dataInput).getTime() : Date.now();
      
      const tipoImagem = document.getElementById('tipoImagem').checked;
      let imagem = null;
      let videoUrl = null;
      let tipo = 'imagem';
      
      if (tipoImagem) {
        const tipoUrl = document.getElementById('tipoUrl').checked;
        
        if (tipoUrl) {
          imagem = document.getElementById('imagem').value;
        } else {
          // Converter imagem para base64
          const file = document.getElementById('imagemFile').files[0];
          if (!file) {
            alert('Por favor selecione uma imagem');
            return;
          }
          
          const reader = new FileReader();
          imagem = await new Promise((resolve) => {
            reader.onload = (e) => resolve(e.target.result);
            reader.readAsDataURL(file);
          });
        }
      } else {
        // Vídeo
        tipo = 'video';
        const tipoVideoUrl = document.getElementById('videoTipoUrl').checked;
        
        if (tipoVideoUrl) {
          videoUrl = document.getElementById('videoUrl').value;
          
          // Extrair thumbnail do YouTube/Vimeo ou usar placeholder
          if (videoUrl.includes('youtube.com') || videoUrl.includes('youtu.be')) {
            const videoId = videoUrl.match(/(?:youtube\\.com\\/watch\\?v=|youtu\\.be\\/)([^&]+)/)?.[1];
            if (videoId) {
              imagem = \`https://img.youtube.com/vi/\${videoId}/maxresdefault.jpg\`;
            }
          } else if (videoUrl.includes('vimeo.com')) {
            imagem = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="400" height="300"%3E%3Crect fill="%23000" width="400" height="300"/%3E%3Ctext fill="%23fff" x="50%25" y="50%25" text-anchor="middle" dy=".3em" font-size="24"%3EVÍDEO%3C/text%3E%3C/svg%3E';
          } else {
            imagem = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="400" height="300"%3E%3Crect fill="%23000" width="400" height="300"/%3E%3Ctext fill="%23fff" x="50%25" y="50%25" text-anchor="middle" dy=".3em" font-size="24"%3EVÍDEO%3C/text%3E%3C/svg%3E';
          }
        } else {
          // Upload de vídeo do computador
          const file = document.getElementById('videoFile').files[0];
          if (!file) {
            alert('Por favor selecione um vídeo');
            return;
          }
          
          // Verificar tamanho (máx 50MB)
          if (file.size > 50 * 1024 * 1024) {
            alert('O vídeo é muito grande! Máximo: 50MB. Por favor use YouTube ou um link externo para vídeos maiores.');
            return;
          }
          
          // Converter vídeo para base64
          const reader = new FileReader();
          videoUrl = await new Promise((resolve) => {
            reader.onload = (e) => resolve(e.target.result);
            reader.readAsDataURL(file);
          });
          
          // Usar placeholder como thumbnail
          imagem = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="400" height="300"%3E%3Crect fill="%23000" width="400" height="300"/%3E%3Ctext fill="%23fff" x="50%25" y="50%25" text-anchor="middle" dy=".3em" font-size="24"%3EVÍDEO%3C/text%3E%3C/svg%3E';
        }
      }
      
      const novaNoticia = {
        id: 'manual_' + Date.now(),
        titulo,
        imagem,
        videoUrl,
        tipo,
        fonte: 'Manual',
        data,
        link: '#',
        manual: true
      };
      
      try {
        const res = await fetch('/admin/api/adicionar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(novaNoticia)
        });
        
        if (res.ok) {
          alert('✅ Notícia adicionada com sucesso!');
          fecharModal();
          carregarNoticias();
        } else {
          alert('❌ Erro ao adicionar notícia');
        }
      } catch(e) {
        alert('❌ Erro: ' + e.message);
      }
    }

    document.getElementById('password').addEventListener('keypress', (e) => {
      if (e.key === 'Enter') login();
    });
  </script>
</body>
</html>`;
    return res.status(200).send(html);
  }

  // API: Listar todas as notícias
  if (path === '/admin/api/noticias') {
    try {
      const noticias = await getNoticias();
      
      // Adicionar notícias manuais do Redis
      if (redis) {
        try {
          const manuais = await redis.get('noticias-manuais');
          if (manuais && Array.isArray(manuais)) {
            noticias.push(...manuais);
            noticias.sort((a, b) => b.data - a.data);
          }
        } catch(e) {
          console.warn('Erro ao ler manuais do Redis:', e.message);
        }
      }
      
      return res.status(200).json(noticias);
    } catch(e) {
      return res.status(500).json({ error: e.message });
    }
  }

  // API: Obter notícias selecionadas
  if (path === '/admin/api/selecionadas') {
    try {
      if (redis) {
        const selecionadas = await redis.get('noticias-selecionadas');
        return res.status(200).json(selecionadas || []);
      }
      return res.status(200).json([]);
    } catch(e) {
      return res.status(200).json([]);
    }
  }

  // API: Salvar seleção
  if (path === '/admin/api/salvar' && req.method === 'POST') {
    try {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        const { ids } = JSON.parse(body);
        
        if (!redis) {
          console.error('ERRO: Redis não está conectado!');
          return res.status(500).json({ error: 'Redis não disponível. Verifique as variáveis de ambiente.' });
        }
        
        try {
          console.log('Salvando seleção no Redis:', ids.length, 'notícias');
          console.log('IDs:', ids);
          
          await redis.set('noticias-selecionadas', ids);
          
          // Verificar se salvou
          const verificacao = await redis.get('noticias-selecionadas');
          console.log('Verificação após salvar:', verificacao ? verificacao.length : 0, 'IDs');
          
          // Salvar timestamp da última atualização para forçar refresh
          await redis.set('last-update', Date.now());
          // Limpar o cache-timestamp para forçar refresh imediato
          await redis.set('cache-timestamp', 0);
          
          console.log('✅ Seleção salva com sucesso no Redis');
          res.status(200).json({ success: true, count: ids.length });
        } catch(redisError) {
          console.error('ERRO ao salvar no Redis:', redisError);
          res.status(500).json({ error: 'Erro ao salvar no Redis: ' + redisError.message });
        }
      });
      return;
    } catch(e) {
      console.error('ERRO geral:', e);
      return res.status(500).json({ error: e.message });
    }
  }

  // API: Adicionar notícia manual
  if (path === '/admin/api/adicionar' && req.method === 'POST') {
    try {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        const noticia = JSON.parse(body);
        
        if (redis) {
          let manuais = await redis.get('noticias-manuais') || [];
          manuais.push(noticia);
          await redis.set('noticias-manuais', manuais);
          await redis.set('last-update', Date.now());
          console.log('Notícia manual adicionada:', noticia.titulo);
          console.log('Total notícias manuais:', manuais.length);
          res.status(200).json({ success: true, id: noticia.id });
        } else {
          res.status(500).json({ error: 'Redis não disponível' });
        }
      });
      return;
    } catch(e) {
      return res.status(500).json({ error: e.message });
    }
  }

  // API: Eliminar notícia manual
  if (path === '/admin/api/eliminar' && req.method === 'POST') {
    try {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        const { id } = JSON.parse(body);
        
        if (redis) {
          let manuais = await redis.get('noticias-manuais') || [];
          manuais = manuais.filter(n => n.id !== id);
          await redis.set('noticias-manuais', manuais);
          await redis.set('last-update', Date.now());
          console.log('Notícia manual eliminada:', id);
          console.log('Total notícias manuais:', manuais.length);
          res.status(200).json({ success: true });
        } else {
          res.status(500).json({ error: 'Redis não disponível' });
        }
      });
      return;
    } catch(e) {
      return res.status(500).json({ error: e.message });
    }
  }

  // API: Forçar atualização do site
  if (path === '/admin/api/forcar-atualizacao' && req.method === 'POST') {
    try {
      if (redis) {
        await redis.set('last-update', Date.now());
        await redis.del('cache-timestamp'); // Limpar timestamp do cache
        res.status(200).json({ success: true });
      } else {
        res.status(500).json({ error: 'Redis não disponível' });
      }
      return;
    } catch(e) {
      return res.status(500).json({ error: e.message });
    }
  }

  // API: Debug - Verificar estado do Redis
  if (path === '/admin/api/debug-redis') {
    try {
      const debug = {
        redisConnected: !!redis,
        envVars: {
          STORAGE_REST_API_URL: !!process.env.STORAGE_REST_API_URL,
          STORAGE_REST_API_TOKEN: !!process.env.STORAGE_REST_API_TOKEN,
          KV_REST_API_URL: !!process.env.KV_REST_API_URL,
          KV_REST_API_TOKEN: !!process.env.KV_REST_API_TOKEN,
        }
      };
      
      if (redis) {
        try {
          const selecionadas = await redis.get('noticias-selecionadas');
          const manuais = await redis.get('noticias-manuais');
          const customizacoes = await redis.get('noticias-customizacoes');
          const lastUpdate = await redis.get('last-update');
          
          debug.data = {
            selecionadasCount: selecionadas ? selecionadas.length : 0,
            selecionadas: selecionadas,
            manuaisCount: manuais ? manuais.length : 0,
            customizacoesCount: customizacoes ? Object.keys(customizacoes).length : 0,
            lastUpdate: lastUpdate
          };
        } catch(e) {
          debug.redisError = e.message;
        }
      }
      
      return res.status(200).json(debug);
    } catch(e) {
      return res.status(500).json({ error: e.message });
    }
  }

  // API: Obter customizações
  if (path === '/admin/api/customizacoes') {
    try {
      if (redis) {
        const customizacoes = await redis.get('noticias-customizacoes') || {};
        return res.status(200).json(customizacoes);
      }
      return res.status(200).json({});
    } catch(e) {
      return res.status(200).json({});
    }
  }

  // API: Salvar customização de notícia
  if (path === '/admin/api/customizar' && req.method === 'POST') {
    try {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        const { id, custom } = JSON.parse(body);
        
        if (redis) {
          let customizacoes = await redis.get('noticias-customizacoes') || {};
          customizacoes[id] = custom;
          await redis.set('noticias-customizacoes', customizacoes);
          await redis.set('last-update', Date.now());
          await redis.set('cache-timestamp', 0);
          console.log('Customização salva para notícia:', id);
          res.status(200).json({ success: true });
        } else {
          res.status(500).json({ error: 'Redis não disponível' });
        }
      });
      return;
    } catch(e) {
      return res.status(500).json({ error: e.message });
    }
  }

  res.status(404).send('Not found');
};