// ============================================================================
// CONFIGURAÇÃO DO SUPABASE (CONECTADO AO SEU PROJETO)
// ============================================================================
const DEFAULT_SUPABASE_URL = 'https://fqufdureumnsluvfjfew.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_ePzjwLSaYECHDzCwCUWBdA_475pzfMK';

let supabaseClient = null;

function getSupabaseCredentials() {
  const url = DEFAULT_SUPABASE_URL !== 'COLE_SUA_SUPABASE_URL_AQUI'
    ? DEFAULT_SUPABASE_URL
    : (localStorage.getItem('itamarati_sb_url') || '');
  const key = DEFAULT_SUPABASE_ANON_KEY !== 'COLE_SUA_SUPABASE_ANON_KEY_AQUI'
    ? DEFAULT_SUPABASE_ANON_KEY
    : (localStorage.getItem('itamarati_sb_key') || '');
  return { url, key };
}

function initSupabaseClient() {
  const { url, key } = getSupabaseCredentials();
  if (!url || !key || !url.startsWith('http')) {
    supabaseClient = null;
    return false;
  }
  supabaseClient = window.supabase.createClient(url, key);
  return true;
}

// ============================================================================
// ESTADO GLOBAL DA APLICAÇÃO
// ============================================================================
const appState = {
  currentScreen: 'splash',
  session: null,
  profile: null,
  roleDetails: null,
  darkMode: false,
  selectedRegisterRole: null,
  cart: [],
  orderType: 'entrega',
  selectedStore: null,
  selectedProvider: null,
  // Estado de Geolocalização e Mapa
  defaultCenter: { lat: -6.4408, lng: -68.2414 }, // Sede urbana de Itamarati - AM
  passengerCoords: null,
  pickupCoords: null,
  pickupAddress: '',
  destCoords: null,
  destAddress: '',
  mapPickMode: null, // 'pickup' | 'dest' | null
  activeRide: null,
  realtimeSubscriptions: []
};

let mapInstance = null;
let routingControl = null;
let passengerMarker = null;
let pickupMarker = null;
let destMarker = null;
let driverMarkersMap = {};
let geoWatchId = null;

// ============================================================================
// INICIALIZAÇÃO E PREFERÊNCIAS LOCAIS (APENAS TEMA)
// ============================================================================
window.addEventListener('DOMContentLoaded', async () => {
  loadThemePreference();
  renderScreen(); // Mostra splash inicial

  const configured = initSupabaseClient();
  if (!configured) {
    setTimeout(() => {
      navigateTo('auth');
    }, 800);
    return;
  }

  try {
    const { data: { session }, error } = await supabaseClient.auth.getSession();
    if (error) throw error;

    if (session && session.user) {
      appState.session = session;
      await loadUserProfileAndRoute(session.user.id);
    } else {
      navigateTo('auth');
    }

    supabaseClient.auth.onAuthStateChange(async (event, session) => {
      appState.session = session;
      if (event === 'SIGNED_OUT') {
        cleanupRealtime();
        appState.profile = null;
        appState.roleDetails = null;
        navigateTo('auth');
      }
    });
  } catch (err) {
    console.error('Erro ao verificar sessão:', err);
    navigateTo('auth');
  }
});

function loadThemePreference() {
  const savedDark = localStorage.getItem('itamarati_dark');
  appState.darkMode = savedDark === 'true';
  if (appState.darkMode) {
    document.documentElement.classList.add('dark');
  } else {
    document.documentElement.classList.remove('dark');
  }
}

function toggleDarkMode() {
  appState.darkMode = !appState.darkMode;
  localStorage.setItem('itamarati_dark', appState.darkMode ? 'true' : 'false');
  if (appState.darkMode) {
    document.documentElement.classList.add('dark');
  } else {
    document.documentElement.classList.remove('dark');
  }
}

// ============================================================================
// UTILITÁRIOS DE UI E FORMATAÇÃO
// ============================================================================
function showToast(message, isError = false) {
  const banner = document.getElementById('toast-banner');
  const content = document.getElementById('toast-content');
  const msgEl = document.getElementById('toast-message');
  if (!banner || !content || !msgEl) return;

  msgEl.textContent = message;
  content.className = `px-4 py-3 rounded-xl shadow-lg text-sm font-medium text-white flex items-center justify-between ${
    isError ? 'bg-red-600' : 'bg-itamarati-dark'
  }`;
  banner.classList.remove('hidden');

  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => {
    banner.classList.add('hidden');
  }, 4500);
}

function hideToast() {
  const banner = document.getElementById('toast-banner');
  if (banner) banner.classList.add('hidden');
}

function formatCurrency(value) {
  return Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatDistance(meters) {
  if (!meters && meters !== 0) return '--';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

function formatDuration(seconds) {
  if (!seconds && seconds !== 0) return '--';
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return `${hrs}h ${rem}min`;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ============================================================================
// CARREGAMENTO DE PERFIL REAL E CONTROLE DE ACESSO POR PERFIL (RBAC)
// ============================================================================
async function loadUserProfileAndRoute(userId) {
  const { data: profile, error } = await supabaseClient
    .from('perfis')
    .select('*')
    .eq('id', userId)
    .single();

  if (error || !profile) {
    showToast('Não foi possível carregar os dados do perfil.', true);
    await logout();
    return;
  }

  if (!profile.ativo || profile.status_aprovacao === 'bloqueado') {
    showToast('Sua conta está suspensa ou bloqueada pela administração.', true);
    await logout();
    return;
  }

  appState.profile = profile;

  // Carregar dados complementares conforme tipo_perfil
  if (profile.tipo_perfil === 'mototaxi' || profile.tipo_perfil === 'entregador') {
    const { data: drv } = await supabaseClient
      .from('motoristas')
      .select('*')
      .eq('perfil_id', userId)
      .maybeSingle();
    appState.roleDetails = drv;
  } else if (profile.tipo_perfil === 'loja' || profile.tipo_perfil === 'fastfood') {
    const { data: est } = await supabaseClient
      .from('estabelecimentos')
      .select('*')
      .eq('proprietario_id', userId)
      .maybeSingle();
    appState.roleDetails = est;
  } else if (profile.tipo_perfil === 'prestador') {
    const { data: prv } = await supabaseClient
      .from('prestadores')
      .select('*')
      .eq('perfil_id', userId)
      .maybeSingle();
    appState.roleDetails = prv;
  } else if (profile.tipo_perfil === 'passageiro') {
    const { data: pas } = await supabaseClient
      .from('passageiros')
      .select('*')
      .eq('perfil_id', userId)
      .maybeSingle();
    appState.roleDetails = pas;
  }

  updateHeaderForRole();
  navigateToHomeForCurrentRole();
}

function getInitialScreenForRole(role) {
  switch (role) {
    case 'passageiro': return 'home';
    case 'mototaxi': return 'driver_dash';
    case 'entregador': return 'delivery_dash';
    case 'loja':
    case 'fastfood': return 'merchant_dash';
    case 'prestador': return 'provider_dash';
    case 'admin': return 'admin';
    default: return 'auth';
  }
}

function navigateToHomeForCurrentRole() {
  if (!appState.profile) {
    navigateTo('auth');
    return;
  }
  navigateTo(getInitialScreenForRole(appState.profile.tipo_perfil));
}

function updateHeaderForRole() {
  const role = appState.profile?.tipo_perfil;
  const cartBtn = document.getElementById('header-cart-btn');
  const adminBtn = document.getElementById('admin-menu-btn');
  const adminDivider = document.getElementById('admin-menu-divider');

  if (cartBtn) {
    if (role === 'passageiro') {
      cartBtn.classList.remove('hidden');
    } else {
      cartBtn.classList.add('hidden');
    }
  }

  if (adminBtn && adminDivider) {
    if (role === 'admin') {
      adminBtn.classList.remove('hidden');
      adminDivider.classList.remove('hidden');
    } else {
      adminBtn.classList.add('hidden');
      adminDivider.classList.add('hidden');
    }
  }
}

function navigateTo(screenId) {
  // Guarda de rotas para impedir acesso cruzado entre perfis
  const role = appState.profile?.tipo_perfil;
  if (appState.profile) {
    const passengerOnly = ['home', 'mototaxi', 'delivery', 'food', 'stores', 'store_detail', 'services', 'provider_detail'];
    if (passengerOnly.includes(screenId) && role !== 'passageiro' && role !== 'admin') {
      screenId = getInitialScreenForRole(role);
    }
    if (screenId === 'driver_dash' && role !== 'mototaxi') {
      screenId = getInitialScreenForRole(role);
    }
    if (screenId === 'delivery_dash' && role !== 'entregador') {
      screenId = getInitialScreenForRole(role);
    }
    if (screenId === 'merchant_dash' && role !== 'loja' && role !== 'fastfood') {
      screenId = getInitialScreenForRole(role);
    }
    if (screenId === 'provider_dash' && role !== 'prestador') {
      screenId = getInitialScreenForRole(role);
    }
    if (screenId === 'admin' && role !== 'admin') {
      showToast('Acesso restrito a administradores autenticados.', true);
      return;
    }
  }

  appState.currentScreen = screenId;
  const header = document.getElementById('main-header');

  if (['splash', 'auth', 'register', 'register_form'].includes(screenId)) {
    header.classList.add('hidden');
  } else {
    header.classList.remove('hidden');
    updateHeaderForRole();
  }

  renderScreen();
}

function renderScreen() {
  const main = document.getElementById('main-content');
  main.innerHTML = '';

  switch (appState.currentScreen) {
    case 'splash':
      main.innerHTML = renderSplashScreen();
      break;
    case 'auth':
      main.innerHTML = renderAuthScreen();
      break;
    case 'register':
      main.innerHTML = renderRegisterSelectionScreen();
      break;
    case 'register_form':
      main.innerHTML = renderRegisterFormScreen();
      break;
    case 'home':
      main.innerHTML = renderPassengerHomeScreen();
      loadHomeHighlights();
      break;
    case 'mototaxi':
      main.innerHTML = renderMototaxiScreen();
      setTimeout(initPassengerMototaxiFlow, 100);
      break;
    case 'delivery':
      main.innerHTML = renderPassengerDeliveryScreen();
      loadPassengerDeliveries();
      break;
    case 'food':
      main.innerHTML = renderEstablishmentsListScreen('fastfood');
      loadEstablishments('fastfood');
      break;
    case 'stores':
      main.innerHTML = renderEstablishmentsListScreen('loja');
      loadEstablishments('loja');
      break;
    case 'store_detail':
      main.innerHTML = renderStoreDetailScreen();
      loadStoreProducts();
      break;
    case 'services':
      main.innerHTML = renderServicesListScreen();
      loadServiceProviders();
      break;
    case 'provider_detail':
      main.innerHTML = renderProviderDetailScreen();
      loadProviderServices();
      break;
    case 'driver_dash':
      main.innerHTML = renderDriverDashboardScreen();
      setTimeout(initDriverDashboardFlow, 100);
      break;
    case 'delivery_dash':
      main.innerHTML = renderDeliveryWorkerDashboardScreen();
      setTimeout(initDeliveryWorkerFlow, 100);
      break;
    case 'merchant_dash':
      main.innerHTML = renderMerchantDashboardScreen();
      loadMerchantCatalogAndOrders();
      break;
    case 'provider_dash':
      main.innerHTML = renderProviderDashboardScreen();
      loadProviderOwnServicesAndRequests();
      break;
    case 'admin':
      main.innerHTML = renderAdminDashboardScreen();
      loadAdminData('indicadores');
      break;
    case 'account':
      main.innerHTML = renderAccountScreen();
      loadAccountHistory();
      break;
    case 'settings':
      main.innerHTML = renderSettingsScreen();
      break;
    case 'help':
      main.innerHTML = renderHelpScreen();
      break;
  }
}

// ============================================================================
// TELAS DE SPLASH, AUTENTICAÇÃO E NOVO CADASTRO (6 CARTÕES)
// ============================================================================
function renderSplashScreen() {
  return `
    <div class="flex-1 bg-itamarati-dark flex flex-col items-center justify-center p-6 text-white text-center">
      <div class="w-24 h-24 rounded-3xl bg-white text-itamarati-dark flex items-center justify-center text-4xl shadow-2xl mb-6">
        <i class="fa-solid fa-motorcycle"></i>
      </div>
      <h1 class="text-3xl font-bold tracking-wider mb-2">ITAMARATI CONECTA</h1>
      <p class="text-emerald-200 text-sm max-w-xs">Mobilidade Urbana, Entregas, Comércio e Serviços • Itamarati - AM</p>
      <div class="mt-8 animate-spin w-8 h-8 border-4 border-emerald-400 border-t-transparent rounded-full"></div>
    </div>
  `;
}

function renderAuthScreen() {
  const { url, key } = getSupabaseCredentials();
  const isConfigured = Boolean(url && key && url.startsWith('http'));

  return `
    <div class="flex-1 flex flex-col justify-center p-6 max-w-sm mx-auto w-full">
      <div class="text-center mb-6">
        <div class="w-16 h-16 bg-itamarati-dark text-white rounded-2xl flex items-center justify-center text-2xl mx-auto mb-3 shadow-lg">
          <i class="fa-solid fa-location-crosshairs"></i>
        </div>
        <h2 class="text-2xl font-bold">Itamarati Conecta</h2>
        <p class="text-sm text-zinc-500 dark:text-zinc-400">Entre com sua conta cadastrada</p>
      </div>

      ${!isConfigured ? `
        <div class="mb-5 p-3.5 bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 rounded-xl text-xs text-amber-900 dark:text-amber-200 space-y-2">
          <p class="font-bold"><i class="fa-solid fa-triangle-exclamation mr-1"></i> Conexão Supabase Pendente</p>
          <p>Para autenticar usuários e gravar dados reais, informe a URL e a chave pública Anon do seu projeto Supabase.</p>
          <button onclick="openSupabaseConfigModal()" class="w-full bg-amber-600 text-white py-2 rounded-lg font-bold hover:bg-amber-700 transition">
            Configurar Supabase Agora
          </button>
        </div>
      ` : ''}

      <form onsubmit="handleLogin(event)" class="space-y-4">
        <div>
          <label class="block text-xs font-semibold uppercase mb-1">E-mail</label>
          <input type="email" id="login-email" required placeholder="seuemail@exemplo.com" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 bg-white dark:bg-zinc-800 text-sm focus:outline-none focus:ring-2 focus:ring-itamarati-primary">
        </div>
        <div>
          <label class="block text-xs font-semibold uppercase mb-1">Senha</label>
          <input type="password" id="login-pass" required placeholder="••••••••" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 bg-white dark:bg-zinc-800 text-sm focus:outline-none focus:ring-2 focus:ring-itamarati-primary">
        </div>
        <button type="submit" id="login-submit-btn" class="w-full bg-itamarati-dark text-white py-3.5 rounded-xl font-bold hover:bg-itamarati-primary transition shadow-lg">
          Entrar
        </button>
      </form>

      <div class="mt-6 text-center text-sm">
        <p class="text-zinc-500">Ainda não possui cadastro?</p>
        <button onclick="navigateTo('register')" class="mt-2 w-full py-3 rounded-xl border-2 border-itamarati-primary text-itamarati-primary font-bold hover:bg-itamarati-soft dark:hover:bg-emerald-950/40 transition">
          Criar Conta Agora
        </button>
      </div>
    </div>
  `;
}

async function handleLogin(e) {
  e.preventDefault();
  if (!supabaseClient) {
    openSupabaseConfigModal();
    return;
  }

  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-pass').value;
  const btn = document.getElementById('login-submit-btn');

  btn.disabled = true;
  btn.textContent = 'Autenticando...';

  try {
    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) throw error;

    if (data.user) {
      await loadUserProfileAndRoute(data.user.id);
    }
  } catch (err) {
    showToast(err.message || 'Falha ao entrar. Verifique e-mail e senha.', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Entrar';
  }
}

// TELA DE SELEÇÃO DE CADASTRO COM 6 CARTÕES CLICÁVEIS
function renderRegisterSelectionScreen() {
  const options = [
    {
      role: 'mototaxi',
      title: 'Sou mototáxi',
      desc: 'Transporte passageiros pela cidade e habilite entregas quando desejar.',
      icon: 'fa-motorcycle',
      color: 'bg-emerald-100 text-itamarati-dark dark:bg-emerald-950 dark:text-emerald-400'
    },
    {
      role: 'entregador',
      title: 'Quero trabalhar com entregas',
      desc: 'Realize entregas de encomendas, lojas e fast food em Itamarati.',
      icon: 'fa-box-open',
      color: 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-400'
    },
    {
      role: 'prestador',
      title: 'Quero prestar serviços',
      desc: 'Divulgue seus serviços profissionais, preços e região de atendimento.',
      icon: 'fa-wrench',
      color: 'bg-teal-100 text-teal-700 dark:bg-teal-950 dark:text-teal-400'
    },
    {
      role: 'loja',
      title: 'Tenho uma loja',
      desc: 'Cadastre seu comércio, catálogo de produtos e receba pedidos.',
      icon: 'fa-store',
      color: 'bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-400'
    },
    {
      role: 'fastfood',
      title: 'Vendo fast food',
      desc: 'Cadastre seu restaurante, lanchonete ou pizzaria com cardápio completo.',
      icon: 'fa-burger',
      color: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-400'
    },
    {
      role: 'passageiro',
      title: 'Passageiro/cliente',
      desc: 'Solicite mototáxi, peça comida, compre em lojas e contrate serviços.',
      icon: 'fa-user',
      color: 'bg-zinc-200 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200'
    }
  ];

  return `
    <div class="flex-1 flex flex-col p-5 overflow-y-auto">
      <div class="flex items-center mb-5">
        <button onclick="navigateTo('auth')" class="w-10 h-10 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mr-3">
          <i class="fa-solid fa-arrow-left"></i>
        </button>
        <div>
          <h2 class="text-2xl font-bold">Cadastre-se</h2>
          <p class="text-xs text-zinc-500">Escolha como deseja utilizar o Itamarati Conecta</p>
        </div>
      </div>

      <div class="space-y-3 pb-6">
        ${options.map(opt => `
          <button onclick="selectRegistrationRole('${opt.role}')" class="w-full text-left custom-surface p-4 rounded-2xl border hover:border-itamarati-primary transition shadow-sm flex items-center space-x-4 group">
            <div class="w-12 h-12 rounded-2xl ${opt.color} flex items-center justify-center text-xl shrink-0 group-hover:scale-105 transition">
              <i class="fa-solid ${opt.icon}"></i>
            </div>
            <div class="flex-1">
              <h3 class="font-bold text-sm text-zinc-900 dark:text-zinc-100">${opt.title}</h3>
              <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">${opt.desc}</p>
            </div>
            <i class="fa-solid fa-chevron-right text-xs text-zinc-400"></i>
          </button>
        `).join('')}
      </div>
    </div>
  `;
}

function selectRegistrationRole(role) {
  appState.selectedRegisterRole = role;
  navigateTo('register_form');
}

function renderRegisterFormScreen() {
  const role = appState.selectedRegisterRole;
  if (!role) {
    navigateTo('register');
    return '';
  }

  const titles = {
    mototaxi: 'Cadastro de Mototáxi',
    entregador: 'Cadastro de Entregador',
    prestador: 'Cadastro de Prestador de Serviços',
    loja: 'Cadastro de Loja / Comércio',
    fastfood: 'Cadastro de Fast Food / Alimentação',
    passageiro: 'Cadastro de Passageiro / Cliente'
  };

  let specificFieldsHtml = '';

  if (role === 'mototaxi' || role === 'entregador') {
    specificFieldsHtml = `
      <div class="p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl text-xs text-amber-800 dark:text-amber-200">
        <i class="fa-solid fa-clock mr-1"></i> Seu cadastro passará por validação administrativa antes de liberar o recebimento de solicitações.
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">CPF *</label>
        <input type="text" id="reg-cpf" required placeholder="000.000.000-00" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Foto do Perfil *</label>
        <input type="file" id="reg-photo-file" accept="image/*" required class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-xs">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Modelo da Motocicleta *</label>
        <input type="text" id="reg-moto-model" required placeholder="Ex: Honda CG 160 Titan" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-xs font-semibold uppercase mb-1">Placa *</label>
          <input type="text" id="reg-moto-plate" required placeholder="ABC-1D23" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm uppercase">
        </div>
        <div>
          <label class="block text-xs font-semibold uppercase mb-1">Cor da Moto *</label>
          <input type="text" id="reg-moto-color" required placeholder="Ex: Vermelha" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
        </div>
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Número da CNH *</label>
        <input type="text" id="reg-cnh-number" required placeholder="Número do registro CNH" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">CNH e Documentação Necessária (Foto/PDF) *</label>
        <input type="file" id="reg-doc-file" accept="image/*,.pdf" required class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-xs">
      </div>
    `;
  } else if (role === 'prestador') {
    specificFieldsHtml = `
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Categoria Profissional *</label>
        <input type="text" id="reg-prov-category" required placeholder="Ex: Eletricista, Encanador, Pedreiro, Técnico..." class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Descrição dos Serviços *</label>
        <textarea id="reg-prov-desc" required rows="3" placeholder="Descreva sua experiência e os serviços realizados..." class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm"></textarea>
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Região de Atendimento *</label>
        <input type="text" id="reg-prov-region" required placeholder="Ex: Centro e todos os bairros de Itamarati" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Foto de Perfil *</label>
        <input type="file" id="reg-photo-file" accept="image/*" required class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-xs">
      </div>
    `;
  } else if (role === 'loja') {
    specificFieldsHtml = `
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Nome do Estabelecimento *</label>
        <input type="text" id="reg-store-name" required placeholder="Nome da loja" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">CPF ou CNPJ *</label>
        <input type="text" id="reg-store-doc" required placeholder="CPF ou CNPJ do estabelecimento" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Categoria Comercial *</label>
        <input type="text" id="reg-store-category" required placeholder="Ex: Supermercado, Farmácia, Vestuário, Construção..." class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Endereço Completo *</label>
        <input type="text" id="reg-store-address" required placeholder="Rua, número, bairro - Itamarati/AM" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Logotipo ou Foto da Loja *</label>
        <input type="file" id="reg-photo-file" accept="image/*" required class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-xs">
      </div>
    `;
  } else if (role === 'fastfood') {
    specificFieldsHtml = `
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Nome do Estabelecimento *</label>
        <input type="text" id="reg-store-name" required placeholder="Nome da lanchonete, restaurante ou pizzaria" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Categoria de Alimentação *</label>
        <input type="text" id="reg-store-category" required placeholder="Ex: Lanches, Pizzaria, Restaurante, Açaí e Sorvetes..." class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Endereço Completo *</label>
        <input type="text" id="reg-store-address" required placeholder="Rua, número, bairro - Itamarati/AM" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Foto ou Logotipo *</label>
        <input type="file" id="reg-photo-file" accept="image/*" required class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-xs">
      </div>
    `;
  } else if (role === 'passageiro') {
    specificFieldsHtml = `
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Endereço (Opcional)</label>
        <input type="text" id="reg-passenger-address" placeholder="Rua, bairro - Itamarati/AM" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>
    `;
  }

  const nameLabel = (role === 'loja' || role === 'fastfood')
    ? 'Nome do Responsável *'
    : 'Nome Completo *';

  return `
    <div class="flex-1 flex flex-col p-5 overflow-y-auto">
      <div class="flex items-center mb-5">
        <button onclick="navigateTo('register')" class="w-10 h-10 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mr-3">
          <i class="fa-solid fa-arrow-left"></i>
        </button>
        <div>
          <h2 class="text-lg font-bold">${titles[role]}</h2>
          <p class="text-xs text-zinc-500">Preencha os dados obrigatórios</p>
        </div>
      </div>

      <form onsubmit="handleRegistrationSubmit(event)" class="space-y-4 pb-8">
        <div>
          <label class="block text-xs font-semibold uppercase mb-1">${nameLabel}</label>
          <input type="text" id="reg-fullname" required placeholder="Digite o nome completo" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
        </div>

        <div>
          <label class="block text-xs font-semibold uppercase mb-1">Telefone / WhatsApp *</label>
          <input type="tel" id="reg-phone" required placeholder="(97) 99100-0000" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
        </div>

        <div>
          <label class="block text-xs font-semibold uppercase mb-1">E-mail *</label>
          <input type="email" id="reg-email" required placeholder="seuemail@exemplo.com" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
        </div>

        <div>
          <label class="block text-xs font-semibold uppercase mb-1">Senha (mín. 6 caracteres) *</label>
          <input type="password" id="reg-password" minlength="6" required placeholder="••••••••" class="w-full px-4 py-3 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
        </div>

        ${specificFieldsHtml}

        <button type="submit" id="reg-submit-btn" class="w-full bg-itamarati-dark text-white py-3.5 rounded-xl font-bold hover:bg-itamarati-primary transition shadow-lg mt-2">
          Finalizar Cadastro
        </button>
      </form>
    </div>
  `;
}

async function uploadFileToSupabase(bucket, file, folderPrefix) {
  if (!file || !supabaseClient) return null;
  const ext = file.name.split('.').pop();
  const filePath = `${folderPrefix}/${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${ext}`;

  const { error } = await supabaseClient.storage.from(bucket).upload(filePath, file, {
    cacheControl: '3600',
    upsert: false
  });

  if (error) {
    console.warn(`Aviso no upload para bucket ${bucket}:`, error.message);
    return null;
  }

  const { data } = supabaseClient.storage.from(bucket).getPublicUrl(filePath);
  return data?.publicUrl || null;
}

async function handleRegistrationSubmit(e) {
  e.preventDefault();
  if (!supabaseClient) {
    openSupabaseConfigModal();
    return;
  }

  const role = appState.selectedRegisterRole;
  const fullName = document.getElementById('reg-fullname').value.trim();
  const phone = document.getElementById('reg-phone').value.trim();
  const email = document.getElementById('reg-email').value.trim();
  const password = document.getElementById('reg-password').value;

  const btn = document.getElementById('reg-submit-btn');
  btn.disabled = true;
  btn.textContent = 'Criando cadastro...';

  try {
    // 1. Criar usuário no Supabase Auth
    const { data: authData, error: authError } = await supabaseClient.auth.signUp({
      email,
      password,
      options: {
        data: {
          nome_completo: fullName,
          tipo_perfil: role,
          telefone: phone
        }
      }
    });

    if (authError) throw authError;
    if (!authData.user) throw new Error('Não foi possível criar o usuário de autenticação.');

    const userId = authData.user.id;
    const isPassenger = role === 'passageiro';
    const initialApproval = isPassenger ? 'aprovado' : 'pendente';

    // 2. Upload de foto de perfil/logotipo se houver
    const photoInput = document.getElementById('reg-photo-file');
    let photoUrl = null;
    if (photoInput && photoInput.files && photoInput.files[0]) {
      const targetBucket = (role === 'loja' || role === 'fastfood') ? 'estabelecimentos' : 'perfis';
      photoUrl = await uploadFileToSupabase(targetBucket, photoInput.files[0], userId);
    }

    // 3. Inserir registro na tabela 'perfis'
    const cpfValue = document.getElementById('reg-cpf')?.value.trim() || null;
    const { error: profileError } = await supabaseClient.from('perfis').insert({
      id: userId,
      nome_completo: fullName,
      cpf_cnpj: cpfValue,
      telefone: phone,
      email: email,
      foto_url: photoUrl,
      tipo_perfil: role,
      status_aprovacao: initialApproval,
      ativo: true
    });

    if (profileError) throw profileError;

    // 4. Inserir dados específicos da categoria
    if (role === 'mototaxi' || role === 'entregador') {
      const docInput = document.getElementById('reg-doc-file');
      let docUrl = null;
      if (docInput && docInput.files && docInput.files[0]) {
        docUrl = await uploadFileToSupabase('documentos', docInput.files[0], userId);
      }

      const { error: drvErr } = await supabaseClient.from('motoristas').insert({
        perfil_id: userId,
        modelo_moto: document.getElementById('reg-moto-model').value.trim(),
        placa: document.getElementById('reg-moto-plate').value.trim().toUpperCase(),
        cor_moto: document.getElementById('reg-moto-color').value.trim(),
        cnh_numero: document.getElementById('reg-cnh-number').value.trim(),
        documento_url: docUrl,
        aceita_entregas: role === 'entregador',
        apenas_entregas: role === 'entregador',
        disponivel: false,
        status_aprovacao: 'pendente'
      });
      if (drvErr) throw drvErr;
    } else if (role === 'prestador') {
      const { error: prvErr } = await supabaseClient.from('prestadores').insert({
        perfil_id: userId,
        categoria_profissional: document.getElementById('reg-prov-category').value.trim(),
        descricao_servicos: document.getElementById('reg-prov-desc').value.trim(),
        regiao_atendimento: document.getElementById('reg-prov-region').value.trim(),
        status_aprovacao: 'pendente'
      });
      if (prvErr) throw prvErr;
    } else if (role === 'loja' || role === 'fastfood') {
      const docEst = document.getElementById('reg-store-doc')?.value.trim() || null;
      const { error: estErr } = await supabaseClient.from('estabelecimentos').insert({
        proprietario_id: userId,
        nome_estabelecimento: document.getElementById('reg-store-name').value.trim(),
        responsavel_nome: fullName,
        cpf_cnpj: docEst,
        telefone: phone,
        endereco: document.getElementById('reg-store-address').value.trim(),
        tipo: role,
        categoria: document.getElementById('reg-store-category').value.trim(),
        logo_url: photoUrl,
        aberto: true,
        status_aprovacao: 'pendente'
      });
      if (estErr) throw estErr;
    } else if (role === 'passageiro') {
      const addr = document.getElementById('reg-passenger-address')?.value.trim() || null;
      const { error: pasErr } = await supabaseClient.from('passageiros').insert({
        perfil_id: userId,
        endereco_padrao: addr
      });
      if (pasErr) throw pasErr;
    }

    showToast('Cadastro realizado com sucesso!');

    if (authData.session) {
      appState.session = authData.session;
      await loadUserProfileAndRoute(userId);
    } else {
      showToast('Verifique seu e-mail para confirmar a conta antes de entrar.');
      navigateTo('auth');
    }
  } catch (err) {
    console.error('Erro no cadastro:', err);
    showToast(err.message || 'Erro ao realizar cadastro.', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Finalizar Cadastro';
  }
}

// ============================================================================
// TELA PRINCIPAL DO PASSAGEIRO / CLIENTE (SEM TRANSPORTE FLUVIAL)
// ============================================================================
function renderPassengerHomeScreen() {
  const firstName = appState.profile?.nome_completo?.split(' ')[0] || 'Cliente';

  return `
    <div class="flex-1 p-4 space-y-5 pb-12">
      <div class="bg-gradient-to-r from-itamarati-dark to-itamarati-primary text-white p-4 rounded-2xl shadow-md">
        <p class="text-xs text-emerald-200">Olá, ${escapeHtml(firstName)}</p>
        <h2 class="font-bold text-base flex items-center gap-1.5 mt-0.5">
          <i class="fa-solid fa-location-dot text-emerald-300"></i> Itamarati - AM
        </h2>
        <p class="text-[11px] text-emerald-100 mt-1">Mobilidade urbana, entregas, comércio local e serviços.</p>
      </div>

      <!-- GRADE DE SERVIÇOS (APENAS TERRESTRE / URBANO / COMÉRCIO) -->
      <div>
        <h3 class="font-bold text-sm uppercase tracking-wider text-zinc-500 mb-3">O que você precisa hoje?</h3>
        <div class="grid grid-cols-3 gap-3">
          <button onclick="navigateTo('mototaxi')" class="custom-surface p-4 rounded-2xl border flex flex-col items-center text-center hover:border-itamarati-primary transition shadow-sm group">
            <div class="w-12 h-12 rounded-2xl bg-emerald-100 dark:bg-emerald-950/60 text-itamarati-primary flex items-center justify-center text-xl mb-2 group-hover:scale-105 transition">
              <i class="fa-solid fa-motorcycle"></i>
            </div>
            <span class="text-xs font-bold">Mototáxi</span>
          </button>

          <button onclick="navigateTo('food')" class="custom-surface p-4 rounded-2xl border flex flex-col items-center text-center hover:border-amber-500 transition shadow-sm group">
            <div class="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-950/60 text-amber-600 flex items-center justify-center text-xl mb-2 group-hover:scale-105 transition">
              <i class="fa-solid fa-burger"></i>
            </div>
            <span class="text-xs font-bold">Fast Food</span>
          </button>

          <button onclick="navigateTo('delivery')" class="custom-surface p-4 rounded-2xl border flex flex-col items-center text-center hover:border-blue-500 transition shadow-sm group">
            <div class="w-12 h-12 rounded-2xl bg-blue-100 dark:bg-blue-950/60 text-blue-600 flex items-center justify-center text-xl mb-2 group-hover:scale-105 transition">
              <i class="fa-solid fa-box-open"></i>
            </div>
            <span class="text-xs font-bold">Entregas</span>
          </button>

          <button onclick="navigateTo('stores')" class="custom-surface p-4 rounded-2xl border flex flex-col items-center text-center hover:border-purple-500 transition shadow-sm group">
            <div class="w-12 h-12 rounded-2xl bg-purple-100 dark:bg-purple-950/60 text-purple-600 flex items-center justify-center text-xl mb-2 group-hover:scale-105 transition">
              <i class="fa-solid fa-store"></i>
            </div>
            <span class="text-xs font-bold">Lojas</span>
          </button>

          <button onclick="navigateTo('services')" class="custom-surface p-4 rounded-2xl border flex flex-col items-center text-center hover:border-teal-500 transition shadow-sm group">
            <div class="w-12 h-12 rounded-2xl bg-teal-100 dark:bg-teal-950/60 text-teal-600 flex items-center justify-center text-xl mb-2 group-hover:scale-105 transition">
              <i class="fa-solid fa-wrench"></i>
            </div>
            <span class="text-xs font-bold">Serviços</span>
          </button>
        </div>
      </div>

      <!-- CORRIDA ATIVA DO PASSAGEIRO (SE HOUVER) -->
      <div id="home-active-ride-container"></div>

      <!-- ESTABELECIMENTOS CADASTRADOS NO BANCO -->
      <div>
        <div class="flex justify-between items-center mb-3">
          <h3 class="font-bold text-base">Estabelecimentos Aprovados</h3>
          <button onclick="navigateTo('food')" class="text-xs text-itamarati-primary font-bold hover:underline">Ver Todos</button>
        </div>
        <div id="home-establishments-list" class="space-y-3">
          <p class="text-xs text-zinc-500 py-4 text-center">Carregando estabelecimentos...</p>
        </div>
      </div>
    </div>
  `;
}

async function loadHomeHighlights() {
  if (!supabaseClient) return;

  // Verificar se há corrida em andamento para o passageiro
  const { data: activeRides } = await supabaseClient
    .from('corridas')
    .select('*')
    .eq('passageiro_id', appState.profile.id)
    .in('status', ['solicitada', 'aceita', 'a_caminho', 'em_andamento'])
    .order('criado_em', { ascending: false })
    .limit(1);

  const activeContainer = document.getElementById('home-active-ride-container');
  if (activeContainer && activeRides && activeRides.length > 0) {
    const ride = activeRides[0];
    appState.activeRide = ride;
    activeContainer.innerHTML = `
      <div onclick="navigateTo('mototaxi')" class="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-400 cursor-pointer flex items-center justify-between">
        <div>
          <span class="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-itamarati-primary text-white">Corrida Ativa • ${escapeHtml(ride.status)}</span>
          <p class="font-bold text-sm mt-1">Destino: ${escapeHtml(ride.destino_endereco)}</p>
          <p class="text-xs text-zinc-500">Toque para acompanhar no mapa em tempo real</p>
        </div>
        <i class="fa-solid fa-chevron-right text-itamarati-primary"></i>
      </div>
    `;
  }

  // Listar estabelecimentos aprovados reais
  const { data: stores, error } = await supabaseClient
    .from('estabelecimentos')
    .select('*')
    .eq('status_aprovacao', 'aprovado')
    .order('criado_em', { ascending: false })
    .limit(6);

  const listEl = document.getElementById('home-establishments-list');
  if (!listEl) return;

  if (error) {
    listEl.innerHTML = `<p class="text-xs text-red-500 text-center py-3">Erro ao carregar estabelecimentos.</p>`;
    return;
  }

  if (!stores || stores.length === 0) {
    listEl.innerHTML = `
      <div class="custom-surface p-5 rounded-2xl border text-center">
        <i class="fa-solid fa-store-slash text-2xl text-zinc-400 mb-2"></i>
        <p class="text-xs text-zinc-500">Nenhum estabelecimento aprovado disponível no momento.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = stores.map(store => renderEstablishmentCard(store)).join('');
}

// ============================================================================
// ÁREA DE MOTOTÁXI + MAPA OPENSTREETMAP + ROTA EXCLUSIVA MOTORISTA -> PASSAGEIRO
// ============================================================================
function renderMototaxiScreen() {
  return `
    <div class="flex-1 flex flex-col">
      <!-- Barra Superior -->
      <div class="p-3 bg-itamarati-dark text-white flex items-center justify-between z-20">
        <div class="flex items-center space-x-3">
          <button onclick="navigateTo('home')" class="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
            <i class="fa-solid fa-arrow-left"></i>
          </button>
          <div>
            <h2 class="font-bold text-sm">Solicitar Mototáxi</h2>
            <p class="text-[11px] text-emerald-200" id="gps-status-label">Localizando GPS...</p>
          </div>
        </div>
        <button onclick="centerMapOnPassengerGPS()" class="px-2.5 py-1.5 rounded-lg bg-white/15 text-xs font-semibold hover:bg-white/25">
          <i class="fa-solid fa-crosshairs mr-1"></i> Meu GPS
        </button>
      </div>

      <!-- MAPA OPENSTREETMAP CORRIGIDO COM RUAS E VIAS -->
      <div class="map-wrapper">
        <div id="mototaxi-map"></div>
      </div>

      <!-- Controles de Seleção Direta no Mapa -->
      <div class="px-3 py-2 bg-zinc-100 dark:bg-zinc-900 border-b dark:border-zinc-800 flex items-center justify-between gap-2 text-xs">
        <span class="text-zinc-500 font-medium">Toque no mapa para marcar:</span>
        <div class="flex gap-1.5">
          <button id="btn-pick-pickup" onclick="setMapPickMode('pickup')" class="px-2.5 py-1 rounded-lg border dark:border-zinc-700 custom-surface font-semibold hover:border-itamarati-primary">
            <i class="fa-solid fa-street-view text-itamarati-primary mr-1"></i> Embarque
          </button>
          <button id="btn-pick-dest" onclick="setMapPickMode('dest')" class="px-2.5 py-1 rounded-lg border dark:border-zinc-700 custom-surface font-semibold hover:border-red-500">
            <i class="fa-solid fa-location-dot text-red-500 mr-1"></i> Destino
          </button>
        </div>
      </div>

      <!-- PAINEL DINÂMICO (CORRIDA ATIVA OU FORMULÁRIO DE SOLICITAÇÃO) -->
      <div id="mototaxi-bottom-panel" class="p-4 flex-1 custom-surface space-y-4 overflow-y-auto">
        <!-- Injetado por renderMototaxiRequestForm() ou renderPassengerActiveRidePanel() -->
      </div>
    </div>
  `;
}

async function initPassengerMototaxiFlow() {
  initLeafletMap('mototaxi-map', true);

  // Obter GPS atual do passageiro
  await detectCurrentLocation(true);

  // Verificar se existe corrida ativa do passageiro
  if (supabaseClient && appState.profile) {
    const { data: rides } = await supabaseClient
      .from('corridas')
      .select('*, motorista:perfis!corridas_motorista_id_fkey(nome_completo, telefone, foto_url)')
      .eq('passageiro_id', appState.profile.id)
      .in('status', ['solicitada', 'aceita', 'a_caminho', 'em_andamento'])
      .order('criado_em', { ascending: false })
      .limit(1);

    if (rides && rides.length > 0) {
      appState.activeRide = rides[0];
      renderPassengerActiveRidePanel();
      subscribeToActiveRide(rides[0].id);
      return;
    }
  }

  renderMototaxiRequestForm();
  await loadAvailableDriversOnMap();
}

function initLeafletMap(containerId, allowMapClick) {
  const container = document.getElementById(containerId);
  if (!container) return;

  if (mapInstance) {
    mapInstance.remove();
    mapInstance = null;
    routingControl = null;
    passengerMarker = null;
    pickupMarker = null;
    destMarker = null;
    driverMarkersMap = {};
  }

  const startCoords = appState.pickupCoords || appState.passengerCoords || appState.defaultCenter;

  mapInstance = L.map(containerId, {
    zoomControl: true,
    attributionControl: true
  }).setView([startCoords.lat, startCoords.lng], 16);

  // Camada OpenStreetMap padrão com todas as ruas, bairros e nomes de vias
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap'
  }).addTo(mapInstance);

  if (allowMapClick) {
    mapInstance.on('click', async (e) => {
      if (!appState.mapPickMode) return;
      const { lat, lng } = e.latlng;
      const addressLabel = await reverseGeocodeNominatim(lat, lng);

      if (appState.mapPickMode === 'pickup') {
        setPickupLocation(lat, lng, addressLabel);
        showToast('Ponto de embarque marcado no mapa.');
      } else if (appState.mapPickMode === 'dest') {
        setDestinationLocation(lat, lng, addressLabel);
        showToast('Destino marcado no mapa.');
      }
      setMapPickMode(null);
    });
  }

  // Recalcular dimensões do container para evitar qualquer área cinza
  setTimeout(() => {
    if (mapInstance) mapInstance.invalidateSize();
  }, 200);
}

function setMapPickMode(mode) {
  appState.mapPickMode = appState.mapPickMode === mode ? null : mode;
  const btnPickup = document.getElementById('btn-pick-pickup');
  const btnDest = document.getElementById('btn-pick-dest');

  if (btnPickup) {
    btnPickup.className = appState.mapPickMode === 'pickup'
      ? 'px-2.5 py-1 rounded-lg bg-itamarati-primary text-white font-bold'
      : 'px-2.5 py-1 rounded-lg border dark:border-zinc-700 custom-surface font-semibold';
  }
  if (btnDest) {
    btnDest.className = appState.mapPickMode === 'dest'
      ? 'px-2.5 py-1 rounded-lg bg-red-600 text-white font-bold'
      : 'px-2.5 py-1 rounded-lg border dark:border-zinc-700 custom-surface font-semibold';
  }

  if (appState.mapPickMode) {
    showToast(`Toque em qualquer rua do mapa para definir o ${appState.mapPickMode === 'pickup' ? 'embarque' : 'destino'}.`);
  }
}

async function getCurrentDevicePosition() {
  // Suporte nativo Capacitor Geolocation se disponível no APK Android, ou Web Geolocation API
  if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Geolocation) {
    const pos = await window.Capacitor.Plugins.Geolocation.getCurrentPosition({
      enableHighAccuracy: true,
      timeout: 10000
    });
    return { lat: pos.coords.latitude, lng: pos.coords.longitude };
  }

  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocalização não suportada pelo navegador.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (err) => reject(err),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });
}

async function detectCurrentLocation(setAsPickup = false) {
  const statusEl = document.getElementById('gps-status-label');
  try {
    const coords = await getCurrentDevicePosition();
    appState.passengerCoords = coords;
    if (statusEl) statusEl.textContent = 'GPS Ativo';

    if (setAsPickup && !appState.pickupCoords) {
      const addr = await reverseGeocodeNominatim(coords.lat, coords.lng);
      setPickupLocation(coords.lat, coords.lng, addr);
    }

    if (mapInstance) {
      mapInstance.setView([coords.lat, coords.lng], 16);
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = 'Sede Itamarati (GPS indisponível)';
    if (setAsPickup && !appState.pickupCoords) {
      const fallback = appState.defaultCenter;
      setPickupLocation(fallback.lat, fallback.lng, 'Centro, Itamarati - AM');
    }
  }
}

function centerMapOnPassengerGPS() {
  detectCurrentLocation(true);
}

function setPickupLocation(lat, lng, addressText) {
  appState.pickupCoords = { lat, lng };
  appState.pickupAddress = addressText;

  const pickupInput = document.getElementById('ride-pickup-input');
  if (pickupInput) pickupInput.value = addressText;

  if (!mapInstance) return;
  if (pickupMarker) mapInstance.removeLayer(pickupMarker);

  pickupMarker = L.marker([lat, lng], {
    icon: L.divIcon({
      className: '',
      html: `<div class="custom-map-marker" style="background:#147A4E; width:32px; height:32px;"><i class="fa-solid fa-user text-xs"></i></div>`,
      iconSize: [32, 32],
      iconAnchor: [16, 16]
    })
  }).addTo(mapInstance).bindPopup(`Embarque: ${escapeHtml(addressText)}`);
}

function setDestinationLocation(lat, lng, addressText) {
  appState.destCoords = { lat, lng };
  appState.destAddress = addressText;

  const destInput = document.getElementById('ride-dest-input');
  if (destInput) destInput.value = addressText;

  const suggestionsBox = document.getElementById('dest-suggestions');
  if (suggestionsBox) suggestionsBox.classList.add('hidden');

  if (!mapInstance) return;
  if (destMarker) mapInstance.removeLayer(destMarker);

  destMarker = L.marker([lat, lng], {
    icon: L.divIcon({
      className: '',
      html: `<div class="custom-map-marker" style="background:#dc2626; width:32px; height:32px;"><i class="fa-solid fa-flag-checkered text-xs"></i></div>`,
      iconSize: [32, 32],
      iconAnchor: [16, 16]
    })
  }).addTo(mapInstance).bindPopup(`Destino: ${escapeHtml(addressText)}`);
}

// AUTOCOMPLETE LIVRE DE ENDEREÇOS (OPENSTREETMAP NOMINATIM - SEM LISTA FECHADA)
let searchDebounceTimer = null;
function onDestinationInput(value) {
  appState.destAddress = value;
  clearTimeout(searchDebounceTimer);

  const box = document.getElementById('dest-suggestions');
  if (!value || value.trim().length < 3) {
    if (box) box.classList.add('hidden');
    return;
  }

  searchDebounceTimer = setTimeout(async () => {
    try {
      const query = encodeURIComponent(value.trim());
      const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=6&countrycodes=br&q=${query}`;
      const res = await fetch(url, { headers: { 'Accept-Language': 'pt-BR' } });
      const results = await res.json();

      if (!box) return;
      if (!results || results.length === 0) {
        box.innerHTML = `<div class="p-3 text-xs text-zinc-500">Nenhuma sugestão exata encontrada. Você pode usar o endereço digitado livremente ou tocar no mapa.</div>`;
        box.classList.remove('hidden');
        return;
      }

      box.innerHTML = results.map(item => {
        const displayName = item.display_name;
        const lat = parseFloat(item.lat);
        const lng = parseFloat(item.lon);
        return `
          <button type="button" onclick="selectAddressSuggestion(${lat}, ${lng}, '${escapeHtml(displayName).replace(/'/g, "\\'")}')" class="w-full text-left px-3 py-2.5 text-xs hover:bg-emerald-50 dark:hover:bg-zinc-800 border-b dark:border-zinc-700 last:border-b-0 flex items-start gap-2">
            <i class="fa-solid fa-location-dot text-itamarati-primary mt-0.5"></i>
            <span class="line-clamp-2">${escapeHtml(displayName)}</span>
          </button>
        `;
      }).join('');
      box.classList.remove('hidden');
    } catch (err) {
      console.warn('Erro ao buscar sugestões de endereço:', err);
    }
  }, 450);
}

function selectAddressSuggestion(lat, lng, address) {
  setDestinationLocation(lat, lng, address);
  if (mapInstance) {
    mapInstance.setView([lat, lng], 16);
  }
}

async function reverseGeocodeNominatim(lat, lng) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`;
    const res = await fetch(url, { headers: { 'Accept-Language': 'pt-BR' } });
    const data = await res.json();
    if (data && data.display_name) {
      return data.display_name.split(',').slice(0, 3).join(',');
    }
  } catch (err) {
    console.warn('Reverse geocode fallback:', err);
  }
  return `Lat ${lat.toFixed(5)}, Lng ${lng.toFixed(5)}`;
}

function renderMototaxiRequestForm() {
  const panel = document.getElementById('mototaxi-bottom-panel');
  if (!panel) return;

  panel.innerHTML = `
    <div class="space-y-3">
      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Ponto de Embarque</label>
        <div class="relative">
          <i class="fa-solid fa-circle-dot text-itamarati-primary absolute left-3.5 top-3.5 text-xs"></i>
          <input type="text" id="ride-pickup-input" value="${escapeHtml(appState.pickupAddress)}" onchange="appState.pickupAddress = this.value" placeholder="Digite seu local de embarque ou marque no mapa" class="w-full pl-9 pr-4 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
        </div>
      </div>

      <div class="relative">
        <label class="block text-xs font-semibold uppercase mb-1">Para onde você vai? (Destino Livre)</label>
        <div class="relative">
          <i class="fa-solid fa-location-dot text-red-500 absolute left-3.5 top-3.5 text-xs"></i>
          <input type="text" id="ride-dest-input" value="${escapeHtml(appState.destAddress)}" oninput="onDestinationInput(this.value)" placeholder="Digite qualquer rua, bairro ou endereço..." autocomplete="off" class="w-full pl-9 pr-4 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
        </div>
        <div id="dest-suggestions" class="absolute left-0 right-0 mt-1 bg-white dark:bg-zinc-900 border dark:border-zinc-700 rounded-xl shadow-xl z-40 max-h-48 overflow-y-auto hidden"></div>
      </div>

      <div>
        <label class="block text-xs font-semibold uppercase mb-1">Valor Proposto da Corrida (R$)</label>
        <input type="number" step="0.50" min="2" id="ride-proposed-price" placeholder="Ex: 10.00" class="w-full px-4 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
      </div>

      <button onclick="submitRideRequest()" id="btn-request-ride" class="w-full bg-itamarati-dark text-white py-3.5 rounded-xl font-bold hover:bg-itamarati-primary transition shadow-md">
        Solicitar Mototáxi Agora
      </button>
    </div>

    <div class="pt-2 border-t dark:border-zinc-800">
      <h3 class="font-bold text-xs uppercase text-zinc-500 mb-2">Mototaxistas Online na Região</h3>
      <div id="online-drivers-list" class="space-y-2">
        <p class="text-xs text-zinc-500">Buscando mototaxistas online...</p>
      </div>
    </div>
  `;
}

async function loadAvailableDriversOnMap() {
  if (!supabaseClient) return;

  const { data: drivers, error } = await supabaseClient
    .from('motoristas')
    .select('*, perfil:perfis!motoristas_perfil_id_fkey(nome_completo, telefone, foto_url)')
    .eq('status_aprovacao', 'aprovado')
    .eq('disponivel', true)
    .eq('apenas_entregas', false);

  const listEl = document.getElementById('online-drivers-list');
  if (!listEl) return;

  if (error || !drivers || drivers.length === 0) {
    listEl.innerHTML = `<p class="text-xs text-zinc-500">Nenhum mototaxista online no momento. Você ainda pode enviar sua solicitação para a fila.</p>`;
    return;
  }

  listEl.innerHTML = drivers.map(drv => `
    <div class="p-3 rounded-xl border dark:border-zinc-800 flex items-center justify-between text-xs">
      <div>
        <p class="font-bold text-sm">${escapeHtml(drv.perfil?.nome_completo || 'Mototaxista')}</p>
        <p class="text-zinc-500">${escapeHtml(drv.modelo_moto)} (${escapeHtml(drv.cor_moto)}) • Placa ${escapeHtml(drv.placa)}</p>
      </div>
      <span class="px-2 py-1 rounded-lg bg-emerald-100 text-itamarati-dark font-bold">Online</span>
    </div>
  `).join('');

  if (mapInstance) {
    drivers.forEach(drv => {
      if (drv.latitude && drv.longitude) {
        const marker = L.marker([drv.latitude, drv.longitude], {
          icon: L.divIcon({
            className: '',
            html: `<div class="custom-map-marker" style="background:#0B4F32; width:30px; height:30px;"><i class="fa-solid fa-motorcycle text-xs"></i></div>`,
            iconSize: [30, 30],
            iconAnchor: [15, 15]
          })
        }).addTo(mapInstance).bindPopup(`${escapeHtml(drv.perfil?.nome_completo || 'Mototáxi')} • ${escapeHtml(drv.placa)}`);
        driverMarkersMap[drv.perfil_id] = marker;
      }
    });
  }
}

async function submitRideRequest() {
  if (!supabaseClient || !appState.profile) return;

  const pickupAddr = document.getElementById('ride-pickup-input')?.value.trim();
  const destAddr = document.getElementById('ride-dest-input')?.value.trim();
  const priceVal = parseFloat(document.getElementById('ride-proposed-price')?.value);

  if (!pickupAddr || !destAddr) {
    showToast('Informe o ponto de embarque e o destino.', true);
    return;
  }
  if (!priceVal || priceVal <= 0) {
    showToast('Informe um valor válido para a corrida.', true);
    return;
  }

  const pCoords = appState.pickupCoords || appState.passengerCoords || appState.defaultCenter;
  const dCoords = appState.destCoords || null;

  const btn = document.getElementById('btn-request-ride');
  btn.disabled = true;
  btn.textContent = 'Enviando solicitação...';

  try {
    const { data, error } = await supabaseClient
      .from('corridas')
      .insert({
        passageiro_id: appState.profile.id,
        tipo_servico: 'mototaxi',
        origem_endereco: pickupAddr,
        origem_lat: pCoords.lat,
        origem_lng: pCoords.lng,
        destino_endereco: destAddr,
        destino_lat: dCoords ? dCoords.lat : null,
        destino_lng: dCoords ? dCoords.lng : null,
        valor_proposto: priceVal,
        status: 'solicitada'
      })
      .select()
      .single();

    if (error) throw error;

    appState.activeRide = data;
    showToast('Solicitação enviada! Aguardando mototaxista aceitar.');
    renderPassengerActiveRidePanel();
    subscribeToActiveRide(data.id);
  } catch (err) {
    showToast(err.message || 'Erro ao solicitar corrida.', true);
    btn.disabled = false;
    btn.textContent = 'Solicitar Mototáxi Agora';
  }
}

// ============================================================================
// ROTEIRIZAÇÃO ESTILO UBER: EXCLUSIVAMENTE MOTORISTA -> PASSAGEIRO ANTES DO INÍCIO
// ============================================================================
function drawDriverToPassengerRoute(driverLat, driverLng, passengerLat, passengerLng, distanceElId, etaElId) {
  if (!mapInstance) return;

  if (routingControl) {
    mapInstance.removeControl(routingControl);
    routingControl = null;
  }

  const driverLatLng = L.latLng(driverLat, driverLng);
  const passengerLatLng = L.latLng(passengerLat, passengerLng);

  routingControl = L.Routing.control({
    waypoints: [driverLatLng, passengerLatLng],
    routeWhileDragging: false,
    addWaypoints: false,
    draggableWaypoints: false,
    fitSelectedRoutes: true,
    createMarker: function (i, wp) {
      const isDriver = i === 0;
      return L.marker(wp.latLng, {
        icon: L.divIcon({
          className: '',
          html: `<div class="custom-map-marker" style="background:${isDriver ? '#0B4F32' : '#147A4E'}; width:34px; height:34px;">
                  <i class="fa-solid ${isDriver ? 'fa-motorcycle' : 'fa-user'} text-xs"></i>
                </div>`,
          iconSize: [34, 34],
          iconAnchor: [17, 17]
        })
      }).bindPopup(isDriver ? 'Localização do Mototaxista' : 'Localização do Passageiro (Embarque)');
    },
    lineOptions: {
      styles: [{ color: '#147A4E', opacity: 0.9, weight: 6 }]
    }
  }).addTo(mapInstance);

  routingControl.on('routesfound', function (e) {
    const routes = e.routes;
    if (routes && routes.length > 0) {
      const summary = routes[0].summary;
      const distText = formatDistance(summary.totalDistance);
      const timeText = formatDuration(summary.totalTime);

      const dEl = document.getElementById(distanceElId);
      const tEl = document.getElementById(etaElId);
      if (dEl) dEl.textContent = distText;
      if (tEl) tEl.textContent = timeText;
    }
  });
}

function drawActiveTripToDestinationRoute(currentLat, currentLng, destLat, destLng) {
  if (!mapInstance || !destLat || !destLng) return;

  if (routingControl) {
    mapInstance.removeControl(routingControl);
    routingControl = null;
  }

  routingControl = L.Routing.control({
    waypoints: [L.latLng(currentLat, currentLng), L.latLng(destLat, destLng)],
    routeWhileDragging: false,
    addWaypoints: false,
    draggableWaypoints: false,
    fitSelectedRoutes: true,
    createMarker: function (i, wp) {
      const isStart = i === 0;
      return L.marker(wp.latLng, {
        icon: L.divIcon({
          className: '',
          html: `<div class="custom-map-marker" style="background:${isStart ? '#147A4E' : '#dc2626'}; width:34px; height:34px;">
                  <i class="fa-solid ${isStart ? 'fa-motorcycle' : 'fa-flag-checkered'} text-xs"></i>
                </div>`,
          iconSize: [34, 34],
          iconAnchor: [17, 17]
        })
      });
    },
    lineOptions: {
      styles: [{ color: '#0B4F32', opacity: 0.9, weight: 6 }]
    }
  }).addTo(mapInstance);
}

function renderPassengerActiveRidePanel() {
  const panel = document.getElementById('mototaxi-bottom-panel');
  const ride = appState.activeRide;
  if (!panel || !ride) return;

  const isApproaching = ride.status === 'aceita' || ride.status === 'a_caminho';
  const isInProgress = ride.status === 'em_andamento';

  panel.innerHTML = `
    <div class="p-4 rounded-2xl border border-itamarati-primary bg-emerald-50/60 dark:bg-emerald-950/30 space-y-3">
      <div class="flex items-center justify-between">
        <span class="px-2.5 py-1 rounded-lg text-xs font-bold uppercase bg-itamarati-primary text-white">
          ${ride.status === 'solicitada' ? 'Procurando Mototaxista...' :
            isApproaching ? 'Mototaxista a Caminho' :
            isInProgress ? 'Corrida em Andamento' : escapeHtml(ride.status)}
        </span>
        <span class="font-bold text-base text-itamarati-dark dark:text-emerald-400">${formatCurrency(ride.valor_proposto)}</span>
      </div>

      ${isApproaching ? `
        <div class="grid grid-cols-2 gap-2 p-3 rounded-xl custom-surface border">
          <div>
            <p class="text-[11px] text-zinc-500">Distância até você</p>
            <p id="passenger-approach-dist" class="font-bold text-base text-itamarati-primary">Calculando...</p>
          </div>
          <div>
            <p class="text-[11px] text-zinc-500">Chegada estimada</p>
            <p id="passenger-approach-eta" class="font-bold text-base text-itamarati-dark dark:text-emerald-300">Calculando...</p>
          </div>
        </div>
      ` : ''}

      <div class="text-xs space-y-1">
        <p><strong>Embarque:</strong> ${escapeHtml(ride.origem_endereco)}</p>
        <p><strong>Destino:</strong> ${escapeHtml(ride.destino_endereco)}</p>
      </div>

      ${ride.status === 'solicitada' ? `
        <button onclick="cancelPassengerRide('${ride.id}')" class="w-full py-2.5 rounded-xl bg-red-600 text-white font-bold text-xs">
          Cancelar Solicitação
        </button>
      ` : ''}
    </div>
  `;

  if (isApproaching && ride.motorista_id) {
    refreshDriverLocationForPassenger(ride.motorista_id, ride.origem_lat, ride.origem_lng);
  } else if (isInProgress && ride.destino_lat && ride.destino_lng) {
    drawActiveTripToDestinationRoute(ride.origem_lat, ride.origem_lng, ride.destino_lat, ride.destino_lng);
  }
}

async function refreshDriverLocationForPassenger(driverId, passengerLat, passengerLng) {
  if (!supabaseClient) return;
  const { data: drv } = await supabaseClient
    .from('motoristas')
    .select('latitude, longitude')
    .eq('perfil_id', driverId)
    .maybeSingle();

  if (drv && drv.latitude && drv.longitude) {
    drawDriverToPassengerRoute(
      drv.latitude,
      drv.longitude,
      passengerLat,
      passengerLng,
      'passenger-approach-dist',
      'passenger-approach-eta'
    );
  }
}

function subscribeToActiveRide(rideId) {
  if (!supabaseClient) return;
  cleanupRealtime();

  const rideChannel = supabaseClient
    .channel(`corrida_${rideId}`)
    .on('postgres_changes', {
      event: 'UPDATE',
      schema: 'public',
      table: 'corridas',
      filter: `id=eq.${rideId}`
    }, (payload) => {
      appState.activeRide = payload.new;
      if (payload.new.status === 'concluida' || payload.new.status === 'cancelada') {
        showToast(payload.new.status === 'concluida' ? 'Corrida finalizada!' : 'Corrida cancelada.');
        appState.activeRide = null;
        cleanupRealtime();
        renderMototaxiRequestForm();
      } else {
        renderPassengerActiveRidePanel();
        if (payload.new.motorista_id) {
          subscribeToDriverMovement(payload.new.motorista_id, payload.new.origem_lat, payload.new.origem_lng);
        }
      }
    })
    .subscribe();

  appState.realtimeSubscriptions.push(rideChannel);

  if (appState.activeRide && appState.activeRide.motorista_id) {
    subscribeToDriverMovement(
      appState.activeRide.motorista_id,
      appState.activeRide.origem_lat,
      appState.activeRide.origem_lng
    );
  }
}

function subscribeToDriverMovement(driverId, passengerLat, passengerLng) {
  const drvChannel = supabaseClient
    .channel(`motorista_loc_${driverId}`)
    .on('postgres_changes', {
      event: 'UPDATE',
      schema: 'public',
      table: 'motoristas',
      filter: `perfil_id=eq.${driverId}`
    }, (payload) => {
      const updated = payload.new;
      if (!appState.activeRide) return;

      if ((appState.activeRide.status === 'aceita' || appState.activeRide.status === 'a_caminho') && updated.latitude && updated.longitude) {
        drawDriverToPassengerRoute(
          updated.latitude,
          updated.longitude,
          passengerLat,
          passengerLng,
          'passenger-approach-dist',
          'passenger-approach-eta'
        );
      } else if (appState.activeRide.status === 'em_andamento' && updated.latitude && updated.longitude && appState.activeRide.destino_lat) {
        drawActiveTripToDestinationRoute(
          updated.latitude,
          updated.longitude,
          appState.activeRide.destino_lat,
          appState.activeRide.destino_lng
        );
      }
    })
    .subscribe();

  appState.realtimeSubscriptions.push(drvChannel);
}

async function cancelPassengerRide(rideId) {
  if (!supabaseClient) return;
  const { error } = await supabaseClient
    .from('corridas')
    .update({ status: 'cancelada' })
    .eq('id', rideId);

  if (!error) {
    appState.activeRide = null;
    cleanupRealtime();
    showToast('Corrida cancelada.');
    renderMototaxiRequestForm();
  }
}

// ============================================================================
// PAINEL DO MOTOTAXISTA (COM HABILITAÇÃO DE ENTREGAS E ROTA MOTORISTA -> PASSAGEIRO)
// ============================================================================
function renderDriverDashboardScreen() {
  const drv = appState.roleDetails || {};
  const isApproved = appState.profile?.status_aprovacao === 'aprovado' && drv.status_aprovacao === 'aprovado';

  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center justify-between">
        <div>
          <h2 class="font-bold text-base">Painel do Mototaxista</h2>
          <p class="text-xs text-emerald-200">${escapeHtml(drv.modelo_moto || '')} • Placa ${escapeHtml(drv.placa || '')}</p>
        </div>
        <span class="px-2.5 py-1 rounded-lg text-xs font-bold ${isApproved ? 'bg-emerald-500 text-white' : 'bg-amber-500 text-white'}">
          ${isApproved ? 'Aprovado' : 'Aguardando Aprovação'}
        </span>
      </div>

      ${!isApproved ? `
        <div class="p-5 m-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 space-y-2">
          <h3 class="font-bold text-sm"><i class="fa-solid fa-hourglass-half mr-1"></i> Cadastro em Análise Administrativa</h3>
          <p class="text-xs leading-relaxed">Seus documentos e CNH foram enviados. Assim que a administração aprovar seu cadastro, você poderá ficar online e receber corridas e entregas.</p>
        </div>
      ` : `
        <!-- CONTROLES DE DISPONIBILIDADE E FUNÇÃO ENTREGADOR -->
        <div class="p-4 border-b dark:border-zinc-800 custom-surface space-y-3">
          <div class="flex items-center justify-between">
            <div>
              <p class="font-bold text-sm">Status Operacional</p>
              <p class="text-xs text-zinc-500">Fique online para receber chamadas</p>
            </div>
            <button id="btn-driver-online" onclick="toggleDriverAvailability()" class="px-4 py-2 rounded-xl text-xs font-bold ${drv.disponivel ? 'bg-emerald-600 text-white' : 'bg-zinc-200 dark:bg-zinc-700 text-zinc-800 dark:text-zinc-200'}">
              ${drv.disponivel ? 'ONLINE (Ativo)' : 'OFFLINE'}
            </button>
          </div>

          <!-- OPÇÃO INTEGRADA DE ENTREGADOR DENTRO DA ÁREA DE MOTOTÁXI -->
          <div class="flex items-center justify-between pt-2 border-t dark:border-zinc-800">
            <div>
              <p class="font-bold text-sm flex items-center gap-1.5">
                <i class="fa-solid fa-box-open text-blue-600"></i> Também fazer entregas
              </p>
              <p class="text-xs text-zinc-500">Receba solicitações de entrega sem criar outra conta</p>
            </div>
            <button id="btn-driver-delivery-mode" onclick="toggleDriverDeliveryMode()" class="px-4 py-2 rounded-xl text-xs font-bold ${drv.aceita_entregas ? 'bg-blue-600 text-white' : 'bg-zinc-200 dark:bg-zinc-700 text-zinc-800 dark:text-zinc-200'}">
              ${drv.aceita_entregas ? 'Habilitado' : 'Desativado'}
            </button>
          </div>
        </div>

        <!-- MAPA DO MOTORISTA -->
        <div class="map-wrapper">
          <div id="driver-map"></div>
        </div>

        <!-- PAINEL DE CORRIDA ATIVA OU SOLICITAÇÕES PENDENTES -->
        <div id="driver-work-panel" class="p-4 flex-1 space-y-3 overflow-y-auto">
          <p class="text-xs text-zinc-500 text-center py-4">Carregando solicitações...</p>
        </div>
      `}
    </div>
  `;
}

async function initDriverDashboardFlow() {
  const isApproved = appState.profile?.status_aprovacao === 'aprovado' && appState.roleDetails?.status_aprovacao === 'aprovado';
  if (!isApproved) return;

  initLeafletMap('driver-map', false);
  startDriverLiveGPSBroadcast();
  await loadDriverCurrentOrOpenRides();
  subscribeToDriverIncomingRides();
}

function startDriverLiveGPSBroadcast() {
  if (geoWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(geoWatchId);
  }

  const updatePos = async (lat, lng) => {
    appState.roleDetails.latitude = lat;
    appState.roleDetails.longitude = lng;

    if (supabaseClient && appState.profile) {
      await supabaseClient
        .from('motoristas')
        .update({ latitude: lat, longitude: lng, atualizado_em: new Date().toISOString() })
        .eq('perfil_id', appState.profile.id);
    }

    // Se houver corrida ativa em deslocamento até o passageiro, recalcula rota e ETA exclusivamente Motorista -> Passageiro
    if (appState.activeRide && (appState.activeRide.status === 'aceita' || appState.activeRide.status === 'a_caminho')) {
      drawDriverToPassengerRoute(
        lat,
        lng,
        appState.activeRide.origem_lat,
        appState.activeRide.origem_lng,
        'driver-to-passenger-dist',
        'driver-to-passenger-eta'
      );
    } else if (appState.activeRide && appState.activeRide.status === 'em_andamento' && appState.activeRide.destino_lat) {
      drawActiveTripToDestinationRoute(lat, lng, appState.activeRide.destino_lat, appState.activeRide.destino_lng);
    }
  };

  if (navigator.geolocation) {
    geoWatchId = navigator.geolocation.watchPosition(
      (pos) => updatePos(pos.coords.latitude, pos.coords.longitude),
      () => updatePos(appState.defaultCenter.lat, appState.defaultCenter.lng),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    );
  }
}

async function toggleDriverAvailability() {
  if (!supabaseClient || !appState.roleDetails) return;
  const newState = !appState.roleDetails.disponivel;

  const { error } = await supabaseClient
    .from('motoristas')
    .update({ disponivel: newState })
    .eq('perfil_id', appState.profile.id);

  if (!error) {
    appState.roleDetails.disponivel = newState;
    showToast(newState ? 'Você está ONLINE!' : 'Você está OFFLINE.');
    renderScreen();
  }
}

async function toggleDriverDeliveryMode() {
  if (!supabaseClient || !appState.roleDetails) return;
  const newState = !appState.roleDetails.aceita_entregas;

  const { error } = await supabaseClient
    .from('motoristas')
    .update({ aceita_entregas: newState })
    .eq('perfil_id', appState.profile.id);

  if (!error) {
    appState.roleDetails.aceita_entregas = newState;
    showToast(newState ? 'Função de entregas habilitada!' : 'Função de entregas desativada.');
    renderScreen();
  }
}

async function loadDriverCurrentOrOpenRides() {
  if (!supabaseClient) return;
  const panel = document.getElementById('driver-work-panel');
  if (!panel) return;

  // 1. Verificar se o motorista já tem uma corrida/entrega ativa
  const { data: activeList } = await supabaseClient
    .from('corridas')
    .select('*, passageiro:perfis!corridas_passageiro_id_fkey(nome_completo, telefone)')
    .eq('motorista_id', appState.profile.id)
    .in('status', ['aceita', 'a_caminho', 'em_andamento'])
    .limit(1);

  if (activeList && activeList.length > 0) {
    appState.activeRide = activeList[0];
    renderDriverActiveRideCard(panel);
    return;
  }

  appState.activeRide = null;

  // 2. Listar solicitações abertas compatíveis
  const allowedTypes = ['mototaxi'];
  if (appState.roleDetails?.aceita_entregas) {
    allowedTypes.push('entrega');
  }

  const { data: openRides, error } = await supabaseClient
    .from('corridas')
    .select('*, passageiro:perfis!corridas_passageiro_id_fkey(nome_completo, telefone)')
    .eq('status', 'solicitada')
    .in('tipo_servico', allowedTypes)
    .order('criado_em', { ascending: false });

  if (error || !openRides || openRides.length === 0) {
    panel.innerHTML = `
      <div class="custom-surface p-5 rounded-2xl border text-center">
        <p class="text-xs text-zinc-500">Nenhuma solicitação disponível no momento. Mantenha-se online.</p>
      </div>
    `;
    return;
  }

  panel.innerHTML = `
    <h3 class="font-bold text-xs uppercase text-zinc-500">Solicitações Disponíveis (${openRides.length})</h3>
    ${openRides.map(r => `
      <div class="custom-surface p-4 rounded-2xl border shadow-sm space-y-2">
        <div class="flex items-center justify-between">
          <span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase ${r.tipo_servico === 'entrega' ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-itamarati-dark'}">
            ${r.tipo_servico === 'entrega' ? 'Entrega' : 'Mototáxi'}
          </span>
          <span class="font-bold text-base text-itamarati-primary">${formatCurrency(r.valor_proposto)}</span>
        </div>
        <p class="text-xs font-bold">${escapeHtml(r.passageiro?.nome_completo || 'Solicitante')}</p>
        <p class="text-xs"><strong>Embarque/Coleta:</strong> ${escapeHtml(r.origem_endereco)}</p>
        <p class="text-xs"><strong>Destino:</strong> ${escapeHtml(r.destino_endereco)}</p>
        ${r.descricao_encomenda ? `<p class="text-xs text-zinc-500"><strong>Volume:</strong> ${escapeHtml(r.descricao_encomenda)}</p>` : ''}
        <button onclick="acceptRideAsDriver('${r.id}')" class="w-full bg-itamarati-dark text-white py-2.5 rounded-xl font-bold text-xs hover:bg-itamarati-primary transition">
          Aceitar Solicitação
        </button>
      </div>
    `).join('')}
  `;
}

async function acceptRideAsDriver(rideId) {
  if (!supabaseClient) return;

  const { data, error } = await supabaseClient
    .from('corridas')
    .update({
      motorista_id: appState.profile.id,
      status: 'aceita',
      aceito_em: new Date().toISOString()
    })
    .eq('id', rideId)
    .eq('status', 'solicitada')
    .select('*, passageiro:perfis!corridas_passageiro_id_fkey(nome_completo, telefone)')
    .single();

  if (error || !data) {
    showToast('Esta solicitação já foi aceita por outro profissional.', true);
    loadDriverCurrentOrOpenRides();
    return;
  }

  appState.activeRide = data;
  showToast('Solicitação aceita! Dirija-se ao ponto de embarque.');
  const panel = document.getElementById('driver-work-panel') || document.getElementById('delivery-worker-panel');
  if (panel) renderDriverActiveRideCard(panel);
}

function renderDriverActiveRideCard(panel) {
  const ride = appState.activeRide;
  if (!ride) return;

  const isApproaching = ride.status === 'aceita' || ride.status === 'a_caminho';
  const drvLat = appState.roleDetails?.latitude || appState.defaultCenter.lat;
  const drvLng = appState.roleDetails?.longitude || appState.defaultCenter.lng;

  panel.innerHTML = `
    <div class="p-4 rounded-2xl border-2 border-itamarati-primary custom-surface space-y-3 shadow-md">
      <div class="flex items-center justify-between">
        <span class="px-2.5 py-1 rounded-lg text-xs font-bold uppercase bg-itamarati-primary text-white">
          ${isApproaching ? 'Indo buscar passageiro' : 'Em deslocamento ao destino'}
        </span>
        <span class="font-bold text-base text-itamarati-primary">${formatCurrency(ride.valor_proposto)}</span>
      </div>

      ${isApproaching ? `
        <!-- CÁLCULO EXCLUSIVO MOTORISTA -> PASSAGEIRO ANTES DO EMBARQUE -->
        <div class="grid grid-cols-2 gap-2 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800">
          <div>
            <p class="text-[11px] text-zinc-500">Distância até o passageiro</p>
            <p id="driver-to-passenger-dist" class="font-bold text-base text-itamarati-primary">Calculando...</p>
          </div>
          <div>
            <p class="text-[11px] text-zinc-500">Tempo estimado de chegada</p>
            <p id="driver-to-passenger-eta" class="font-bold text-base text-itamarati-dark dark:text-emerald-300">Calculando...</p>
          </div>
        </div>
      ` : ''}

      <div class="text-xs space-y-1">
        <p><strong>Cliente:</strong> ${escapeHtml(ride.passageiro?.nome_completo || 'Cliente')} (${escapeHtml(ride.passageiro?.telefone || '')})</p>
        <p><strong>Ponto de Embarque:</strong> ${escapeHtml(ride.origem_endereco)}</p>
        ${!isApproaching ? `<p><strong>Destino Final:</strong> ${escapeHtml(ride.destino_endereco)}</p>` : ''}
      </div>

      ${isApproaching ? `
        <button onclick="startRideWithPassenger('${ride.id}')" class="w-full bg-itamarati-dark text-white py-3 rounded-xl font-bold text-xs hover:bg-itamarati-primary transition">
          Cheguei / Iniciar Corrida
        </button>
      ` : `
        <button onclick="completeRide('${ride.id}')" class="w-full bg-emerald-600 text-white py-3 rounded-xl font-bold text-xs hover:bg-emerald-700 transition">
          Finalizar Corrida / Entrega
        </button>
      `}
    </div>
  `;

  if (isApproaching) {
    drawDriverToPassengerRoute(
      drvLat,
      drvLng,
      ride.origem_lat,
      ride.origem_lng,
      'driver-to-passenger-dist',
      'driver-to-passenger-eta'
    );
  } else if (ride.destino_lat && ride.destino_lng) {
    drawActiveTripToDestinationRoute(drvLat, drvLng, ride.destino_lat, ride.destino_lng);
  }
}

async function startRideWithPassenger(rideId) {
  if (!supabaseClient) return;
  const { data, error } = await supabaseClient
    .from('corridas')
    .update({ status: 'em_andamento', iniciado_em: new Date().toISOString() })
    .eq('id', rideId)
    .select('*, passageiro:perfis!corridas_passageiro_id_fkey(nome_completo, telefone)')
    .single();

  if (!error && data) {
    appState.activeRide = data;
    showToast('Corrida iniciada! Navegando para o destino final.');
    const panel = document.getElementById('driver-work-panel') || document.getElementById('delivery-worker-panel');
    if (panel) renderDriverActiveRideCard(panel);
  }
}

async function completeRide(rideId) {
  if (!supabaseClient) return;
  const { error } = await supabaseClient
    .from('corridas')
    .update({ status: 'concluida', finalizado_em: new Date().toISOString() })
    .eq('id', rideId);

  if (!error) {
    appState.activeRide = null;
    if (routingControl && mapInstance) {
      mapInstance.removeControl(routingControl);
      routingControl = null;
    }
    showToast('Serviço finalizado com sucesso!');
    loadDriverCurrentOrOpenRides();
  }
}

function subscribeToDriverIncomingRides() {
  if (!supabaseClient) return;
  cleanupRealtime();

  const channel = supabaseClient
    .channel('novas_corridas_driver')
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'corridas'
    }, () => {
      if (!appState.activeRide) {
        loadDriverCurrentOrOpenRides();
      }
    })
    .subscribe();

  appState.realtimeSubscriptions.push(channel);
}

// ============================================================================
// PAINEL DO ENTREGADOR DEDICADO
// ============================================================================
function renderDeliveryWorkerDashboardScreen() {
  const drv = appState.roleDetails || {};
  const isApproved = appState.profile?.status_aprovacao === 'aprovado' && drv.status_aprovacao === 'aprovado';

  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center justify-between">
        <div>
          <h2 class="font-bold text-base">Painel do Entregador</h2>
          <p class="text-xs text-emerald-200">${escapeHtml(drv.modelo_moto || '')} • ${escapeHtml(drv.placa || '')}</p>
        </div>
        <span class="px-2.5 py-1 rounded-lg text-xs font-bold ${isApproved ? 'bg-emerald-500 text-white' : 'bg-amber-500 text-white'}">
          ${isApproved ? 'Aprovado' : 'Pendente'}
        </span>
      </div>

      ${!isApproved ? `
        <div class="p-5 m-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 text-xs text-amber-900 dark:text-amber-200">
          Seu cadastro de entregador está em análise pela administração.
        </div>
      ` : `
        <div class="p-4 border-b dark:border-zinc-800 custom-surface flex items-center justify-between">
          <span class="font-bold text-sm">Disponível para Entregas</span>
          <button onclick="toggleDriverAvailability()" class="px-4 py-2 rounded-xl text-xs font-bold ${drv.disponivel ? 'bg-emerald-600 text-white' : 'bg-zinc-200 dark:bg-zinc-700'}">
            ${drv.disponivel ? 'ONLINE' : 'OFFLINE'}
          </button>
        </div>
        <div class="map-wrapper">
          <div id="delivery-map"></div>
        </div>
        <div id="delivery-worker-panel" class="p-4 flex-1 space-y-3 overflow-y-auto"></div>
      `}
    </div>
  `;
}

async function initDeliveryWorkerFlow() {
  const isApproved = appState.profile?.status_aprovacao === 'aprovado' && appState.roleDetails?.status_aprovacao === 'aprovado';
  if (!isApproved) return;

  initLeafletMap('delivery-map', false);
  startDriverLiveGPSBroadcast();

  const panel = document.getElementById('delivery-worker-panel');
  if (!panel || !supabaseClient) return;

  const { data: activeList } = await supabaseClient
    .from('corridas')
    .select('*, passageiro:perfis!corridas_passageiro_id_fkey(nome_completo, telefone)')
    .eq('motorista_id', appState.profile.id)
    .in('status', ['aceita', 'a_caminho', 'em_andamento'])
    .limit(1);

  if (activeList && activeList.length > 0) {
    appState.activeRide = activeList[0];
    renderDriverActiveRideCard(panel);
    return;
  }

  const { data: deliveries } = await supabaseClient
    .from('corridas')
    .select('*, passageiro:perfis!corridas_passageiro_id_fkey(nome_completo, telefone)')
    .eq('status', 'solicitada')
    .eq('tipo_servico', 'entrega')
    .order('criado_em', { ascending: false });

  if (!deliveries || deliveries.length === 0) {
    panel.innerHTML = `<p class="text-xs text-zinc-500 text-center py-4">Nenhuma entrega aguardando no momento.</p>`;
    return;
  }

  panel.innerHTML = deliveries.map(r => `
    <div class="custom-surface p-4 rounded-2xl border space-y-2">
      <div class="flex justify-between items-center">
        <span class="text-xs font-bold text-blue-600 uppercase">Entrega</span>
        <span class="font-bold text-sm text-itamarati-primary">${formatCurrency(r.valor_proposto)}</span>
      </div>
      <p class="text-xs"><strong>Coleta:</strong> ${escapeHtml(r.origem_endereco)}</p>
      <p class="text-xs"><strong>Entrega:</strong> ${escapeHtml(r.destino_endereco)}</p>
      <p class="text-xs text-zinc-500">${escapeHtml(r.descricao_encomenda || '')}</p>
      <button onclick="acceptRideAsDriver('${r.id}')" class="w-full bg-itamarati-dark text-white py-2.5 rounded-xl font-bold text-xs">
        Aceitar Entrega
      </button>
    </div>
  `).join('');
}

// ============================================================================
// SOLICITAÇÃO DE ENTREGAS PELO PASSAGEIRO / CLIENTE
// ============================================================================
function renderPassengerDeliveryScreen() {
  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center space-x-3">
        <button onclick="navigateTo('home')" class="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
          <i class="fa-solid fa-arrow-left"></i>
        </button>
        <h2 class="font-bold text-lg">Solicitar Entrega</h2>
      </div>

      <div class="p-4 space-y-4 flex-1 overflow-y-auto">
        <form onsubmit="submitPackageDelivery(event)" class="custom-surface p-4 rounded-2xl border space-y-3">
          <h3 class="font-bold text-sm">Detalhes da Encomenda</h3>
          <div>
            <label class="block text-xs font-semibold uppercase mb-1">Local de Retirada *</label>
            <input type="text" id="del-pickup" required placeholder="Endereço onde o entregador vai buscar" class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
          </div>
          <div>
            <label class="block text-xs font-semibold uppercase mb-1">Local de Entrega *</label>
            <input type="text" id="del-dest" required placeholder="Endereço de destino da entrega" class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
          </div>
          <div>
            <label class="block text-xs font-semibold uppercase mb-1">Descrição do Volume *</label>
            <textarea id="del-desc" required rows="2" placeholder="O que será transportado?" class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm"></textarea>
          </div>
          <div>
            <label class="block text-xs font-semibold uppercase mb-1">Valor Proposto da Entrega (R$) *</label>
            <input type="number" step="0.50" min="2" id="del-price" required placeholder="Ex: 10.00" class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
          </div>
          <button type="submit" class="w-full bg-itamarati-primary text-white py-3 rounded-xl font-bold text-sm hover:bg-itamarati-dark transition">
            Chamar Entregador
          </button>
        </form>

        <div>
          <h3 class="font-bold text-xs uppercase text-zinc-500 mb-2">Minhas Solicitações de Entrega</h3>
          <div id="passenger-deliveries-list" class="space-y-2"></div>
        </div>
      </div>
    </div>
  `;
}

async function submitPackageDelivery(e) {
  e.preventDefault();
  if (!supabaseClient || !appState.profile) return;

  const coords = appState.passengerCoords || appState.defaultCenter;
  const { error } = await supabaseClient.from('corridas').insert({
    passageiro_id: appState.profile.id,
    tipo_servico: 'entrega',
    origem_endereco: document.getElementById('del-pickup').value.trim(),
    origem_lat: coords.lat,
    origem_lng: coords.lng,
    destino_endereco: document.getElementById('del-dest').value.trim(),
    descricao_encomenda: document.getElementById('del-desc').value.trim(),
    valor_proposto: parseFloat(document.getElementById('del-price').value),
    status: 'solicitada'
  });

  if (error) {
    showToast(error.message, true);
    return;
  }

  showToast('Solicitação de entrega enviada aos entregadores e mototaxistas habilitados!');
  e.target.reset();
  loadPassengerDeliveries();
}

async function loadPassengerDeliveries() {
  if (!supabaseClient || !appState.profile) return;
  const listEl = document.getElementById('passenger-deliveries-list');
  if (!listEl) return;

  const { data } = await supabaseClient
    .from('corridas')
    .select('*')
    .eq('passageiro_id', appState.profile.id)
    .eq('tipo_servico', 'entrega')
    .order('criado_em', { ascending: false });

  if (!data || data.length === 0) {
    listEl.innerHTML = `<p class="text-xs text-zinc-500">Nenhuma entrega solicitada ainda.</p>`;
    return;
  }

  listEl.innerHTML = data.map(d => `
    <div class="custom-surface p-3 rounded-xl border text-xs space-y-1">
      <div class="flex justify-between font-bold">
        <span>${escapeHtml(d.destino_endereco)}</span>
        <span class="text-itamarati-primary uppercase">${escapeHtml(d.status)}</span>
      </div>
      <p class="text-zinc-500">${escapeHtml(d.descricao_encomenda || '')} • ${formatCurrency(d.valor_proposto)}</p>
    </div>
  `).join('');
}

// ============================================================================
// LOJAS, FAST FOOD E CARRINHO INTEGRADO AO SUPABASE
// ============================================================================
function renderEstablishmentsListScreen(tipo) {
  const isFood = tipo === 'fastfood';
  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center space-x-3">
        <button onclick="navigateTo('home')" class="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
          <i class="fa-solid fa-arrow-left"></i>
        </button>
        <div>
          <h2 class="font-bold text-lg">${isFood ? 'Fast Food & Alimentação' : 'Lojas & Comércio Local'}</h2>
          <p class="text-xs text-emerald-200">Estabelecimentos verificados em Itamarati</p>
        </div>
      </div>

      <div class="p-4 flex-1 space-y-3 overflow-y-auto" id="establishments-container">
        <p class="text-xs text-zinc-500 text-center py-6">Carregando...</p>
      </div>
    </div>
  `;
}

async function loadEstablishments(tipo) {
  if (!supabaseClient) return;
  const container = document.getElementById('establishments-container');
  if (!container) return;

  const { data: stores, error } = await supabaseClient
    .from('estabelecimentos')
    .select('*')
    .eq('tipo', tipo)
    .eq('status_aprovacao', 'aprovado')
    .order('nome_estabelecimento', { ascending: true });

  if (error || !stores || stores.length === 0) {
    container.innerHTML = `
      <div class="custom-surface p-6 rounded-2xl border text-center">
        <p class="text-xs text-zinc-500">Nenhum estabelecimento cadastrado e aprovado nesta categoria ainda.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = stores.map(store => renderEstablishmentCard(store)).join('');
}

function renderEstablishmentCard(store) {
  const logo = store.logo_url || '';
  return `
    <div onclick='openStoreDetail(${JSON.stringify(store).replace(/'/g, "&#39;")})' class="custom-surface p-3.5 rounded-2xl border flex items-center space-x-3 cursor-pointer hover:border-itamarati-primary transition shadow-sm">
      ${logo
        ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(store.nome_estabelecimento)}" class="w-16 h-16 rounded-xl object-cover">`
        : `<div class="w-16 h-16 rounded-xl bg-emerald-100 dark:bg-emerald-950 text-itamarati-primary flex items-center justify-center text-2xl shrink-0">
             <i class="fa-solid ${store.tipo === 'fastfood' ? 'fa-burger' : 'fa-store'}"></i>
           </div>`
      }
      <div class="flex-1 min-w-0">
        <h4 class="font-bold text-sm truncate">${escapeHtml(store.nome_estabelecimento)}</h4>
        <p class="text-xs text-itamarati-primary font-medium">${escapeHtml(store.categoria || '')}</p>
        <p class="text-[11px] text-zinc-500 truncate mt-0.5"><i class="fa-solid fa-location-dot mr-1"></i>${escapeHtml(store.endereco || '')}</p>
      </div>
      <i class="fa-solid fa-chevron-right text-xs text-zinc-400"></i>
    </div>
  `;
}

function openStoreDetail(store) {
  appState.selectedStore = store;
  navigateTo('store_detail');
}

function renderStoreDetailScreen() {
  const store = appState.selectedStore;
  if (!store) return '';

  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center space-x-3">
        <button onclick="navigateTo('${store.tipo === 'fastfood' ? 'food' : 'stores'}')" class="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
          <i class="fa-solid fa-arrow-left"></i>
        </button>
        <div class="min-w-0">
          <h2 class="font-bold text-base truncate">${escapeHtml(store.nome_estabelecimento)}</h2>
          <p class="text-xs text-emerald-200 truncate">${escapeHtml(store.categoria || '')}</p>
        </div>
      </div>

      <div class="p-4 flex-1 space-y-3 overflow-y-auto" id="store-products-list">
        <p class="text-xs text-zinc-500 text-center py-6">Carregando catálogo...</p>
      </div>
    </div>
  `;
}

async function loadStoreProducts() {
  if (!supabaseClient || !appState.selectedStore) return;
  const listEl = document.getElementById('store-products-list');
  if (!listEl) return;

  const { data: products, error } = await supabaseClient
    .from('produtos')
    .select('*')
    .eq('estabelecimento_id', appState.selectedStore.id)
    .eq('disponivel', true)
    .order('criado_em', { ascending: false });

  if (error || !products || products.length === 0) {
    listEl.innerHTML = `<p class="text-xs text-zinc-500 text-center py-6">Este estabelecimento ainda não cadastrou itens no catálogo.</p>`;
    return;
  }

  listEl.innerHTML = products.map(item => `
    <div class="custom-surface p-3.5 rounded-2xl border flex items-center justify-between gap-3 shadow-sm">
      ${item.imagem_url
        ? `<img src="${escapeHtml(item.imagem_url)}" class="w-20 h-20 rounded-xl object-cover shrink-0">`
        : `<div class="w-16 h-16 rounded-xl bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-400 shrink-0"><i class="fa-solid fa-image"></i></div>`
      }
      <div class="flex-1 min-w-0">
        <h4 class="font-bold text-sm">${escapeHtml(item.nome)}</h4>
        <p class="text-xs text-zinc-500 line-clamp-2 mt-0.5">${escapeHtml(item.descricao || '')}</p>
        ${item.adicionais ? `<p class="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5">Adicionais: ${escapeHtml(item.adicionais)}</p>` : ''}
        <span class="text-sm font-bold text-itamarati-primary mt-1 block">${formatCurrency(item.preco)}</span>
      </div>
      <button onclick='addToCart(${JSON.stringify(item).replace(/'/g, "&#39;")})' class="w-10 h-10 rounded-xl bg-itamarati-primary text-white flex items-center justify-center shadow hover:bg-itamarati-dark transition shrink-0">
        <i class="fa-solid fa-plus"></i>
      </button>
    </div>
  `).join('');
}

function addToCart(product) {
  if (appState.cart.length > 0 && appState.cart[0].estabelecimento_id !== product.estabelecimento_id) {
    if (!confirm('Seu carrinho possui itens de outro estabelecimento. Deseja limpar o carrinho para adicionar este item?')) {
      return;
    }
    appState.cart = [];
  }

  const existing = appState.cart.find(i => i.id === product.id);
  if (existing) {
    existing.qty += 1;
  } else {
    appState.cart.push({
      id: product.id,
      estabelecimento_id: product.estabelecimento_id,
      nome: product.nome,
      preco: Number(product.preco),
      qty: 1
    });
  }
  updateCartBadge();
  showToast(`${product.nome} adicionado ao carrinho.`);
}

function updateCartBadge() {
  const badge = document.getElementById('cart-badge');
  if (!badge) return;
  const total = appState.cart.reduce((acc, item) => acc + item.qty, 0);
  if (total > 0) {
    badge.textContent = total;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

function openCartModal() {
  const container = document.getElementById('cart-items-container');
  const totalEl = document.getElementById('cart-total');
  const addrInput = document.getElementById('cart-delivery-address');

  if (addrInput && !addrInput.value && appState.roleDetails?.endereco_padrao) {
    addrInput.value = appState.roleDetails.endereco_padrao;
  }

  if (appState.cart.length === 0) {
    container.innerHTML = `<p class="text-center text-zinc-500 py-8 text-sm">Seu carrinho está vazio.</p>`;
    totalEl.textContent = 'R$ 0,00';
  } else {
    container.innerHTML = appState.cart.map((item, idx) => `
      <div class="flex justify-between items-center border-b dark:border-zinc-800 pb-2.5">
        <div>
          <h4 class="font-bold text-sm">${escapeHtml(item.nome)}</h4>
          <p class="text-xs text-zinc-500">${formatCurrency(item.preco)} x ${item.qty}</p>
        </div>
        <div class="flex items-center gap-2">
          <span class="font-bold text-sm text-itamarati-primary">${formatCurrency(item.preco * item.qty)}</span>
          <button onclick="removeCartItem(${idx})" class="text-red-500 text-xs p-1"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>
    `).join('');

    const sum = appState.cart.reduce((acc, i) => acc + i.preco * i.qty, 0);
    totalEl.textContent = formatCurrency(sum);
  }

  document.getElementById('cart-modal').classList.remove('hidden');
}

function removeCartItem(index) {
  appState.cart.splice(index, 1);
  updateCartBadge();
  openCartModal();
}

function closeCartModal() {
  document.getElementById('cart-modal').classList.add('hidden');
}

function setOrderType(type) {
  appState.orderType = type;
  const btnDel = document.getElementById('btn-delivery');
  const btnPic = document.getElementById('btn-pickup');
  btnDel.className = type === 'entrega'
    ? 'px-3 py-1 rounded-lg text-xs font-bold bg-itamarati-primary text-white'
    : 'px-3 py-1 rounded-lg text-xs font-bold bg-zinc-200 dark:bg-zinc-700 text-zinc-800 dark:text-zinc-200';
  btnPic.className = type === 'retirada'
    ? 'px-3 py-1 rounded-lg text-xs font-bold bg-itamarati-primary text-white'
    : 'px-3 py-1 rounded-lg text-xs font-bold bg-zinc-200 dark:bg-zinc-700 text-zinc-800 dark:text-zinc-200';
}

async function checkoutOrder() {
  if (!supabaseClient || !appState.profile) return;
  if (appState.cart.length === 0) {
    showToast('Adicione itens ao carrinho antes de finalizar.', true);
    return;
  }

  const address = document.getElementById('cart-delivery-address').value.trim();
  if (appState.orderType === 'entrega' && !address) {
    showToast('Informe o endereço de entrega.', true);
    return;
  }

  const paymentMethod = document.getElementById('cart-payment-method').value;
  const total = appState.cart.reduce((acc, i) => acc + i.preco * i.qty, 0);
  const storeId = appState.cart[0].estabelecimento_id;

  const btn = document.getElementById('checkout-submit-btn');
  btn.disabled = true;
  btn.textContent = 'Enviando pedido...';

  try {
    const { data: order, error: orderErr } = await supabaseClient
      .from('pedidos')
      .insert({
        cliente_id: appState.profile.id,
        estabelecimento_id: storeId,
        modalidade: appState.orderType,
        endereco_entrega: address || 'Retirada no balcão',
        forma_pagamento: paymentMethod,
        valor_total: total,
        status: 'pendente'
      })
      .select()
      .single();

    if (orderErr) throw orderErr;

    const itemsPayload = appState.cart.map(item => ({
      pedido_id: order.id,
      produto_id: item.id,
      quantidade: item.qty,
      preco_unitario: item.preco
    }));

    const { error: itemsErr } = await supabaseClient.from('pedido_itens').insert(itemsPayload);
    if (itemsErr) throw itemsErr;

    appState.cart = [];
    updateCartBadge();
    closeCartModal();
    showToast('Pedido enviado ao estabelecimento com sucesso!');
  } catch (err) {
    showToast(err.message || 'Erro ao enviar pedido.', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Enviar Pedido';
  }
}

// ============================================================================
// PRESTADORES DE SERVIÇOS (VISUALIZAÇÃO E CONTRATAÇÃO PELO PASSAGEIRO)
// ============================================================================
function renderServicesListScreen() {
  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center space-x-3">
        <button onclick="navigateTo('home')" class="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
          <i class="fa-solid fa-arrow-left"></i>
        </button>
        <div>
          <h2 class="font-bold text-lg">Prestadores de Serviços</h2>
          <p class="text-xs text-emerald-200">Profissionais aprovados em Itamarati</p>
        </div>
      </div>

      <div class="p-4 flex-1 space-y-3 overflow-y-auto" id="service-providers-list">
        <p class="text-xs text-zinc-500 text-center py-6">Carregando profissionais...</p>
      </div>
    </div>
  `;
}

async function loadServiceProviders() {
  if (!supabaseClient) return;
  const listEl = document.getElementById('service-providers-list');
  if (!listEl) return;

  const { data: providers, error } = await supabaseClient
    .from('prestadores')
    .select('*, perfil:perfis!prestadores_perfil_id_fkey(nome_completo, telefone, foto_url)')
    .eq('status_aprovacao', 'aprovado');

  if (error || !providers || providers.length === 0) {
    listEl.innerHTML = `<p class="text-xs text-zinc-500 text-center py-6">Nenhum prestador de serviços aprovado no momento.</p>`;
    return;
  }

  listEl.innerHTML = providers.map(p => `
    <div onclick='openProviderDetail(${JSON.stringify(p).replace(/'/g, "&#39;")})' class="custom-surface p-4 rounded-2xl border shadow-sm cursor-pointer hover:border-itamarati-primary transition space-y-2">
      <div class="flex items-center justify-between">
        <h3 class="font-bold text-sm">${escapeHtml(p.perfil?.nome_completo || 'Profissional')}</h3>
        <span class="text-xs bg-emerald-100 dark:bg-emerald-950 text-itamarati-primary font-bold px-2.5 py-1 rounded-lg">${escapeHtml(p.categoria_profissional)}</span>
      </div>
      <p class="text-xs text-zinc-600 dark:text-zinc-300 line-clamp-2">${escapeHtml(p.descricao_servicos || '')}</p>
      <p class="text-[11px] text-zinc-500"><i class="fa-solid fa-map-pin mr-1"></i> ${escapeHtml(p.regiao_atendimento || '')}</p>
    </div>
  `).join('');
}

function openProviderDetail(provider) {
  appState.selectedProvider = provider;
  navigateTo('provider_detail');
}

function renderProviderDetailScreen() {
  const p = appState.selectedProvider;
  if (!p) return '';

  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center space-x-3">
        <button onclick="navigateTo('services')" class="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
          <i class="fa-solid fa-arrow-left"></i>
        </button>
        <div>
          <h2 class="font-bold text-base">${escapeHtml(p.perfil?.nome_completo || 'Prestador')}</h2>
          <p class="text-xs text-emerald-200">${escapeHtml(p.categoria_profissional)}</p>
        </div>
      </div>

      <div class="p-4 space-y-4 flex-1 overflow-y-auto">
        <div class="custom-surface p-4 rounded-2xl border space-y-2">
          <p class="text-xs text-zinc-600 dark:text-zinc-300">${escapeHtml(p.descricao_servicos || '')}</p>
          <p class="text-xs text-zinc-500"><strong>Região:</strong> ${escapeHtml(p.regiao_atendimento || '')}</p>
          <p class="text-xs text-zinc-500"><strong>Contato:</strong> ${escapeHtml(p.perfil?.telefone || '')}</p>
        </div>

        <h3 class="font-bold text-sm">Tabela de Serviços</h3>
        <div id="provider-services-catalog" class="space-y-2.5">
          <p class="text-xs text-zinc-500">Carregando serviços...</p>
        </div>
      </div>
    </div>
  `;
}

async function loadProviderServices() {
  if (!supabaseClient || !appState.selectedProvider) return;
  const box = document.getElementById('provider-services-catalog');
  if (!box) return;

  const { data: services } = await supabaseClient
    .from('servicos')
    .select('*')
    .eq('prestador_id', appState.selectedProvider.id)
    .eq('ativo', true);

  if (!services || services.length === 0) {
    box.innerHTML = `<p class="text-xs text-zinc-500">Nenhum serviço específico listado ainda.</p>`;
    return;
  }

  box.innerHTML = services.map(s => `
    <div class="custom-surface p-3.5 rounded-2xl border flex items-center justify-between gap-3">
      <div>
        <h4 class="font-bold text-sm">${escapeHtml(s.titulo)}</h4>
        <p class="text-xs text-zinc-500">${escapeHtml(s.descricao || '')}</p>
        <p class="text-sm font-bold text-itamarati-primary mt-1">${formatCurrency(s.preco)}</p>
      </div>
      <button onclick="hireService('${s.id}', '${escapeHtml(s.titulo)}', ${s.preco})" class="px-3.5 py-2 rounded-xl bg-itamarati-primary text-white text-xs font-bold">
        Contratar
      </button>
    </div>
  `).join('');
}

async function hireService(serviceId, title, price) {
  if (!supabaseClient || !appState.profile || !appState.selectedProvider) return;
  const obs = prompt(`Descreva o que você precisa para "${title}" e seu endereço:`);
  if (!obs) return;

  const { error } = await supabaseClient.from('solicitacoes_servico').insert({
    cliente_id: appState.profile.id,
    prestador_id: appState.selectedProvider.id,
    servico_id: serviceId,
    observacoes: obs,
    valor_acordado: price,
    status: 'solicitado'
  });

  if (error) {
    showToast(error.message, true);
    return;
  }
  showToast('Solicitação enviada ao prestador de serviços!');
}

// ============================================================================
// PAINEL DO COMERCIANTE (LOJA E FAST FOOD - CRUD COMPLETO DE CATÁLOGO E PEDIDOS)
// ============================================================================
function renderMerchantDashboardScreen() {
  const est = appState.roleDetails || {};
  const isApproved = appState.profile?.status_aprovacao === 'aprovado' && est.status_aprovacao === 'aprovado';
  const isFastFood = appState.profile?.tipo_perfil === 'fastfood';

  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center justify-between">
        <div>
          <h2 class="font-bold text-base">${escapeHtml(est.nome_estabelecimento || 'Meu Estabelecimento')}</h2>
          <p class="text-xs text-emerald-200">${isFastFood ? 'Fast Food & Alimentação' : 'Loja & Comércio'}</p>
        </div>
        <span class="px-2.5 py-1 rounded-lg text-xs font-bold ${isApproved ? 'bg-emerald-500 text-white' : 'bg-amber-500 text-white'}">
          ${isApproved ? 'Aprovado' : 'Pendente'}
        </span>
      </div>

      ${!isApproved ? `
        <div class="p-5 m-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 text-xs text-amber-900 dark:text-amber-200">
          Seu estabelecimento está aguardando aprovação administrativa para aparecer aos clientes.
        </div>
      ` : `
        <div class="p-4 space-y-5 flex-1 overflow-y-auto">
          <!-- FORMULÁRIO PARA CADASTRAR PRODUTO / ALIMENTO -->
          <form onsubmit="handleAddMerchantProduct(event)" class="custom-surface p-4 rounded-2xl border space-y-3">
            <h3 class="font-bold text-sm">${isFastFood ? 'Cadastrar Alimento / Bebida no Cardápio' : 'Cadastrar Produto no Catálogo'}</h3>
            <input type="text" id="prod-name" required placeholder="${isFastFood ? 'Nome do prato, lanche ou bebida' : 'Nome do produto'}" class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
            <textarea id="prod-desc" rows="2" placeholder="Descrição detalhada..." class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm"></textarea>
            ${isFastFood ? `
              <input type="text" id="prod-addons" placeholder="Adicionais opcionais (ex: Bacon, Cheddar, Calabresa)" class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
            ` : ''}
            <div class="grid grid-cols-2 gap-2">
              <input type="number" step="0.01" min="0.50" id="prod-price" required placeholder="Preço (R$)" class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
              <input type="file" id="prod-photo" accept="image/*" class="w-full px-2 py-2 rounded-xl border dark:border-zinc-700 custom-surface text-xs">
            </div>
            <button type="submit" id="btn-save-prod" class="w-full bg-itamarati-primary text-white py-2.5 rounded-xl font-bold text-xs">
              + Adicionar ao Catálogo
            </button>
          </form>

          <!-- LISTA DE PRODUTOS CADASTRADOS -->
          <div>
            <h3 class="font-bold text-sm mb-2">Itens Cadastrados</h3>
            <div id="merchant-products-list" class="space-y-2"></div>
          </div>

          <!-- PEDIDOS RECEBIDOS -->
          <div>
            <h3 class="font-bold text-sm mb-2">Pedidos Recebidos</h3>
            <div id="merchant-orders-list" class="space-y-2"></div>
          </div>
        </div>
      `}
    </div>
  `;
}

async function handleAddMerchantProduct(e) {
  e.preventDefault();
  if (!supabaseClient || !appState.roleDetails) return;

  const btn = document.getElementById('btn-save-prod');
  btn.disabled = true;
  btn.textContent = 'Salvando...';

  try {
    const fileInput = document.getElementById('prod-photo');
    let imgUrl = null;
    if (fileInput && fileInput.files && fileInput.files[0]) {
      imgUrl = await uploadFileToSupabase('produtos', fileInput.files[0], appState.roleDetails.id);
    }

    const { error } = await supabaseClient.from('produtos').insert({
      estabelecimento_id: appState.roleDetails.id,
      nome: document.getElementById('prod-name').value.trim(),
      descricao: document.getElementById('prod-desc').value.trim(),
      adicionais: document.getElementById('prod-addons')?.value.trim() || null,
      preco: parseFloat(document.getElementById('prod-price').value),
      imagem_url: imgUrl,
      disponivel: true
    });

    if (error) throw error;
    showToast('Item adicionado ao catálogo!');
    e.target.reset();
    loadMerchantCatalogAndOrders();
  } catch (err) {
    showToast(err.message || 'Erro ao cadastrar item.', true);
  } finally {
    btn.disabled = false;
    btn.textContent = '+ Adicionar ao Catálogo';
  }
}

async function loadMerchantCatalogAndOrders() {
  if (!supabaseClient || !appState.roleDetails) return;

  const { data: prods } = await supabaseClient
    .from('produtos')
    .select('*')
    .eq('estabelecimento_id', appState.roleDetails.id)
    .order('criado_em', { ascending: false });

  const prodList = document.getElementById('merchant-products-list');
  if (prodList) {
    if (!prods || prods.length === 0) {
      prodList.innerHTML = `<p class="text-xs text-zinc-500">Nenhum item cadastrado ainda.</p>`;
    } else {
      prodList.innerHTML = prods.map(p => `
        <div class="custom-surface p-3 rounded-xl border flex items-center justify-between text-xs">
          <div>
            <p class="font-bold">${escapeHtml(p.nome)} - ${formatCurrency(p.preco)}</p>
            <p class="text-zinc-500">${escapeHtml(p.descricao || '')}</p>
          </div>
          <button onclick="deleteMerchantProduct('${p.id}')" class="text-red-500 p-2"><i class="fa-solid fa-trash"></i></button>
        </div>
      `).join('');
    }
  }

  const { data: orders } = await supabaseClient
    .from('pedidos')
    .select('*, cliente:perfis!pedidos_cliente_id_fkey(nome_completo, telefone)')
    .eq('estabelecimento_id', appState.roleDetails.id)
    .order('criado_em', { ascending: false });

  const ordList = document.getElementById('merchant-orders-list');
  if (ordList) {
    if (!orders || orders.length === 0) {
      ordList.innerHTML = `<p class="text-xs text-zinc-500">Nenhum pedido recebido ainda.</p>`;
    } else {
      ordList.innerHTML = orders.map(o => `
        <div class="custom-surface p-3 rounded-xl border space-y-1.5 text-xs">
          <div class="flex justify-between font-bold">
            <span>${escapeHtml(o.cliente?.nome_completo || 'Cliente')}</span>
            <span class="text-itamarati-primary">${formatCurrency(o.valor_total)}</span>
          </div>
          <p class="text-zinc-500">${escapeHtml(o.modalidade)} • ${escapeHtml(o.endereco_entrega)}</p>
          <div class="flex items-center justify-between pt-1">
            <span class="uppercase font-bold text-[10px] px-2 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800">${escapeHtml(o.status)}</span>
            ${o.status === 'pendente' ? `
              <button onclick="updateOrderStatus('${o.id}', 'em_preparo')" class="px-3 py-1 rounded-lg bg-itamarati-primary text-white font-bold">Aceitar Pedido</button>
            ` : o.status === 'em_preparo' ? `
              <button onclick="updateOrderStatus('${o.id}', 'concluido')" class="px-3 py-1 rounded-lg bg-emerald-600 text-white font-bold">Concluir</button>
            ` : ''}
          </div>
        </div>
      `).join('');
    }
  }
}

async function deleteMerchantProduct(id) {
  if (!supabaseClient) return;
  await supabaseClient.from('produtos').delete().eq('id', id);
  loadMerchantCatalogAndOrders();
}

async function updateOrderStatus(orderId, newStatus) {
  if (!supabaseClient) return;
  await supabaseClient.from('pedidos').update({ status: newStatus }).eq('id', orderId);
  showToast('Status do pedido atualizado.');
  loadMerchantCatalogAndOrders();
}

// ============================================================================
// PAINEL DO PRESTADOR DE SERVIÇOS (CRUD DE SERVIÇOS E PREÇOS)
// ============================================================================
function renderProviderDashboardScreen() {
  const prv = appState.roleDetails || {};
  const isApproved = appState.profile?.status_aprovacao === 'aprovado' && prv.status_aprovacao === 'aprovado';

  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center justify-between">
        <div>
          <h2 class="font-bold text-base">Painel do Prestador</h2>
          <p class="text-xs text-emerald-200">${escapeHtml(prv.categoria_profissional || '')}</p>
        </div>
        <span class="px-2.5 py-1 rounded-lg text-xs font-bold ${isApproved ? 'bg-emerald-500 text-white' : 'bg-amber-500 text-white'}">
          ${isApproved ? 'Aprovado' : 'Pendente'}
        </span>
      </div>

      ${!isApproved ? `
        <div class="p-5 m-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 text-xs text-amber-900 dark:text-amber-200">
          Seu perfil profissional está aguardando aprovação administrativa.
        </div>
      ` : `
        <div class="p-4 space-y-4 flex-1 overflow-y-auto">
          <form onsubmit="handleAddProviderService(event)" class="custom-surface p-4 rounded-2xl border space-y-3">
            <h3 class="font-bold text-sm">Cadastrar Serviço e Preço</h3>
            <input type="text" id="srv-title" required placeholder="Nome do serviço (ex: Instalação de chuveiro)" class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
            <textarea id="srv-desc" rows="2" placeholder="Detalhes do que está incluso..." class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm"></textarea>
            <input type="number" step="0.01" min="1" id="srv-price" required placeholder="Valor do serviço (R$)" class="w-full px-3 py-2.5 rounded-xl border dark:border-zinc-700 custom-surface text-sm">
            <button type="submit" class="w-full bg-itamarati-primary text-white py-2.5 rounded-xl font-bold text-xs">
              + Cadastrar Serviço
            </button>
          </form>

          <div>
            <h3 class="font-bold text-sm mb-2">Meus Serviços Cadastrados</h3>
            <div id="provider-own-services" class="space-y-2"></div>
          </div>

          <div>
            <h3 class="font-bold text-sm mb-2">Solicitações de Clientes</h3>
            <div id="provider-requests-list" class="space-y-2"></div>
          </div>
        </div>
      `}
    </div>
  `;
}

async function handleAddProviderService(e) {
  e.preventDefault();
  if (!supabaseClient || !appState.roleDetails) return;

  const { error } = await supabaseClient.from('servicos').insert({
    prestador_id: appState.roleDetails.id,
    titulo: document.getElementById('srv-title').value.trim(),
    descricao: document.getElementById('srv-desc').value.trim(),
    preco: parseFloat(document.getElementById('srv-price').value),
    ativo: true
  });

  if (error) {
    showToast(error.message, true);
    return;
  }

  showToast('Serviço cadastrado!');
  e.target.reset();
  loadProviderOwnServicesAndRequests();
}

async function loadProviderOwnServicesAndRequests() {
  if (!supabaseClient || !appState.roleDetails) return;

  const { data: list } = await supabaseClient
    .from('servicos')
    .select('*')
    .eq('prestador_id', appState.roleDetails.id);

  const box = document.getElementById('provider-own-services');
  if (box) {
    box.innerHTML = (!list || list.length === 0)
      ? `<p class="text-xs text-zinc-500">Nenhum serviço cadastrado.</p>`
      : list.map(s => `
          <div class="custom-surface p-3 rounded-xl border flex justify-between items-center text-xs">
            <div>
              <p class="font-bold">${escapeHtml(s.titulo)} - ${formatCurrency(s.preco)}</p>
              <p class="text-zinc-500">${escapeHtml(s.descricao || '')}</p>
            </div>
            <button onclick="deleteProviderService('${s.id}')" class="text-red-500 p-2"><i class="fa-solid fa-trash"></i></button>
          </div>
        `).join('');
  }

  const { data: reqs } = await supabaseClient
    .from('solicitacoes_servico')
    .select('*, cliente:perfis!solicitacoes_servico_cliente_id_fkey(nome_completo, telefone)')
    .eq('prestador_id', appState.roleDetails.id)
    .order('criado_em', { ascending: false });

  const reqBox = document.getElementById('provider-requests-list');
  if (reqBox) {
    reqBox.innerHTML = (!reqs || reqs.length === 0)
      ? `<p class="text-xs text-zinc-500">Nenhuma solicitação recebida.</p>`
      : reqs.map(r => `
          <div class="custom-surface p-3 rounded-xl border text-xs space-y-1">
            <p class="font-bold">${escapeHtml(r.cliente?.nome_completo || 'Cliente')} (${escapeHtml(r.cliente?.telefone || '')})</p>
            <p class="text-zinc-500">${escapeHtml(r.observacoes || '')}</p>
            <p class="font-bold text-itamarati-primary">${formatCurrency(r.valor_acordado)} • ${escapeHtml(r.status)}</p>
          </div>
        `).join('');
  }
}

async function deleteProviderService(id) {
  if (!supabaseClient) return;
  await supabaseClient.from('servicos').delete().eq('id', id);
  loadProviderOwnServicesAndRequests();
}

// ============================================================================
// ÁREA ADMINISTRATIVA REAL (PROTEGIDA POR SUPABASE AUTH + PERFIL ADMIN + RLS)
// ============================================================================
function openAdminArea() {
  if (!appState.profile || appState.profile.tipo_perfil !== 'admin') {
    showToast('Acesso negado. Apenas usuários com perfil administrativo autorizado podem acessar.', true);
    return;
  }
  navigateTo('admin');
}

function renderAdminDashboardScreen() {
  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center justify-between">
        <div>
          <h2 class="font-bold text-base">Área Administrativa (ADM)</h2>
          <p class="text-xs text-emerald-200">Gestão e Governança • Itamarati Conecta</p>
        </div>
      </div>

      <!-- Abas Administrativas -->
      <div class="flex overflow-x-auto border-b dark:border-zinc-800 custom-surface text-xs font-bold">
        <button onclick="loadAdminData('indicadores')" class="px-3.5 py-3 hover:text-itamarati-primary whitespace-nowrap">Indicadores</button>
        <button onclick="loadAdminData('aprovacoes')" class="px-3.5 py-3 hover:text-itamarati-primary whitespace-nowrap">Aprovações</button>
        <button onclick="loadAdminData('usuarios')" class="px-3.5 py-3 hover:text-itamarati-primary whitespace-nowrap">Usuários</button>
        <button onclick="loadAdminData('categorias')" class="px-3.5 py-3 hover:text-itamarati-primary whitespace-nowrap">Categorias</button>
        <button onclick="loadAdminData('operacoes')" class="px-3.5 py-3 hover:text-itamarati-primary whitespace-nowrap">Corridas & Pedidos</button>
      </div>

      <div id="admin-tab-content" class="p-4 flex-1 space-y-3 overflow-y-auto">
        <p class="text-xs text-zinc-500 text-center py-6">Carregando dados administrativos...</p>
      </div>
    </div>
  `;
}

async function loadAdminData(tab) {
  if (!supabaseClient || appState.profile?.tipo_perfil !== 'admin') return;
  const container = document.getElementById('admin-tab-content');
  if (!container) return;

  container.innerHTML = `<p class="text-xs text-zinc-500 text-center py-6">Carregando...</p>`;

  if (tab === 'indicadores') {
    const [uRes, mRes, eRes, cRes, pRes] = await Promise.all([
      supabaseClient.from('perfis').select('*', { count: 'exact', head: true }),
      supabaseClient.from('motoristas').select('*', { count: 'exact', head: true }),
      supabaseClient.from('estabelecimentos').select('*', { count: 'exact', head: true }),
      supabaseClient.from('corridas').select('*', { count: 'exact', head: true }),
      supabaseClient.from('pedidos').select('*', { count: 'exact', head: true })
    ]);

    container.innerHTML = `
      <div class="grid grid-cols-2 gap-3">
        <div class="custom-surface p-4 rounded-2xl border text-center">
          <p class="text-2xl font-bold text-itamarati-primary">${uRes.count || 0}</p>
          <p class="text-xs text-zinc-500 mt-1">Usuários Cadastrados</p>
        </div>
        <div class="custom-surface p-4 rounded-2xl border text-center">
          <p class="text-2xl font-bold text-emerald-600">${mRes.count || 0}</p>
          <p class="text-xs text-zinc-500 mt-1">Mototáxis & Entregadores</p>
        </div>
        <div class="custom-surface p-4 rounded-2xl border text-center">
          <p class="text-2xl font-bold text-amber-500">${eRes.count || 0}</p>
          <p class="text-xs text-zinc-500 mt-1">Lojas & Fast Food</p>
        </div>
        <div class="custom-surface p-4 rounded-2xl border text-center">
          <p class="text-2xl font-bold text-blue-600">${(cRes.count || 0) + (pRes.count || 0)}</p>
          <p class="text-xs text-zinc-500 mt-1">Corridas e Pedidos</p>
        </div>
      </div>
    `;
  } else if (tab === 'aprovacoes') {
    const { data: pendingProfiles } = await supabaseClient
      .from('perfis')
      .select('*')
      .eq('status_aprovacao', 'pendente')
      .order('criado_em', { ascending: false });

    if (!pendingProfiles || pendingProfiles.length === 0) {
      container.innerHTML = `<p class="text-xs text-zinc-500 text-center py-6">Nenhum cadastro pendente de aprovação.</p>`;
      return;
    }

    container.innerHTML = pendingProfiles.map(p => `
      <div class="custom-surface p-4 rounded-2xl border space-y-2 text-xs">
        <div class="flex justify-between font-bold">
          <span>${escapeHtml(p.nome_completo)}</span>
          <span class="uppercase text-amber-600">${escapeHtml(p.tipo_perfil)}</span>
        </div>
        <p class="text-zinc-500">${escapeHtml(p.email)} • ${escapeHtml(p.telefone || '')}</p>
        ${p.cpf_cnpj ? `<p class="text-zinc-500">CPF/CNPJ: ${escapeHtml(p.cpf_cnpj)}</p>` : ''}
        <div class="flex gap-2 pt-2">
          <button onclick="decideProfileApproval('${p.id}', '${p.tipo_perfil}', 'aprovado')" class="flex-1 bg-emerald-600 text-white py-2 rounded-xl font-bold">Aprovar</button>
          <button onclick="decideProfileApproval('${p.id}', '${p.tipo_perfil}', 'reprovado')" class="flex-1 bg-red-600 text-white py-2 rounded-xl font-bold">Reprovar</button>
        </div>
      </div>
    `).join('');
  } else if (tab === 'usuarios') {
    const { data: users } = await supabaseClient
      .from('perfis')
      .select('*')
      .order('criado_em', { ascending: false });

    container.innerHTML = (users || []).map(u => `
      <div class="custom-surface p-3.5 rounded-2xl border flex items-center justify-between text-xs">
        <div>
          <p class="font-bold">${escapeHtml(u.nome_completo)} <span class="text-[10px] uppercase text-itamarati-primary">(${escapeHtml(u.tipo_perfil)})</span></p>
          <p class="text-zinc-500">${escapeHtml(u.email)} • Status: ${escapeHtml(u.status_aprovacao)}</p>
        </div>
        ${u.tipo_perfil !== 'admin' ? `
          <button onclick="toggleUserSuspension('${u.id}', ${u.ativo})" class="px-3 py-1.5 rounded-lg font-bold ${u.ativo ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'}">
            ${u.ativo ? 'Suspender' : 'Reativar'}
          </button>
        ` : ''}
      </div>
    `).join('');
  } else if (tab === 'categorias') {
    const { data: cats } = await supabaseClient.from('categorias').select('*').order('nome', { ascending: true });

    container.innerHTML = `
      <form onsubmit="addAdminCategory(event)" class="flex gap-2 mb-3">
        <input type="text" id="new-cat-name" required placeholder="Nova categoria..." class="flex-1 px-3 py-2 rounded-xl border dark:border-zinc-700 custom-surface text-xs">
        <select id="new-cat-group" class="px-2 py-2 rounded-xl border dark:border-zinc-700 custom-surface text-xs">
          <option value="loja">Loja</option>
          <option value="fastfood">Fast Food</option>
          <option value="servico">Serviço</option>
        </select>
        <button type="submit" class="px-3 py-2 rounded-xl bg-itamarati-primary text-white text-xs font-bold">+</button>
      </form>
      <div class="space-y-2">
        ${(cats || []).map(c => `
          <div class="custom-surface p-3 rounded-xl border flex justify-between items-center text-xs">
            <span><strong>${escapeHtml(c.nome)}</strong> (${escapeHtml(c.grupo)})</span>
            <button onclick="deleteAdminCategory('${c.id}')" class="text-red-500"><i class="fa-solid fa-trash"></i></button>
          </div>
        `).join('')}
      </div>
    `;
  } else if (tab === 'operacoes') {
    const [{ data: rides }, { data: orders }] = await Promise.all([
      supabaseClient.from('corridas').select('*').order('criado_em', { ascending: false }).limit(20),
      supabaseClient.from('pedidos').select('*').order('criado_em', { ascending: false }).limit(20)
    ]);

    container.innerHTML = `
      <h3 class="font-bold text-xs uppercase text-zinc-500">Últimas Corridas e Entregas</h3>
      ${(rides || []).map(r => `
        <div class="custom-surface p-3 rounded-xl border text-xs">
          <div class="flex justify-between font-bold">
            <span>${escapeHtml(r.tipo_servico)} • ${escapeHtml(r.status)}</span>
            <span>${formatCurrency(r.valor_proposto)}</span>
          </div>
          <p class="text-zinc-500 truncate">${escapeHtml(r.origem_endereco)} → ${escapeHtml(r.destino_endereco)}</p>
        </div>
      `).join('') || '<p class="text-xs text-zinc-500">Sem corridas registradas.</p>'}

      <h3 class="font-bold text-xs uppercase text-zinc-500 pt-3">Últimos Pedidos</h3>
      ${(orders || []).map(o => `
        <div class="custom-surface p-3 rounded-xl border text-xs flex justify-between">
          <span>Pedido #${o.id.slice(0, 6)} (${escapeHtml(o.status)})</span>
          <span class="font-bold">${formatCurrency(o.valor_total)}</span>
        </div>
      `).join('') || '<p class="text-xs text-zinc-500">Sem pedidos registrados.</p>'}
    `;
  }
}

async function decideProfileApproval(perfilId, tipoPerfil, decision) {
  if (!supabaseClient) return;

  await supabaseClient.from('perfis').update({ status_aprovacao: decision }).eq('id', perfilId);

  if (tipoPerfil === 'mototaxi' || tipoPerfil === 'entregador') {
    await supabaseClient.from('motoristas').update({ status_aprovacao: decision }).eq('perfil_id', perfilId);
  } else if (tipoPerfil === 'loja' || tipoPerfil === 'fastfood') {
    await supabaseClient.from('estabelecimentos').update({ status_aprovacao: decision }).eq('proprietario_id', perfilId);
  } else if (tipoPerfil === 'prestador') {
    await supabaseClient.from('prestadores').update({ status_aprovacao: decision }).eq('perfil_id', perfilId);
  }

  await supabaseClient.from('aprovacoes_admin').insert({
    admin_id: appState.profile.id,
    perfil_alvo_id: perfilId,
    decisao: decision
  });

  showToast(`Cadastro marcado como ${decision}.`);
  loadAdminData('aprovacoes');
}

async function toggleUserSuspension(perfilId, currentlyActive) {
  if (!supabaseClient) return;
  await supabaseClient
    .from('perfis')
    .update({
      ativo: !currentlyActive,
      status_aprovacao: !currentlyActive ? 'aprovado' : 'bloqueado'
    })
    .eq('id', perfilId);

  showToast(!currentlyActive ? 'Conta reativada.' : 'Conta suspensa.');
  loadAdminData('usuarios');
}

async function addAdminCategory(e) {
  e.preventDefault();
  if (!supabaseClient) return;
  await supabaseClient.from('categorias').insert({
    nome: document.getElementById('new-cat-name').value.trim(),
    grupo: document.getElementById('new-cat-group').value,
    ativo: true
  });
  loadAdminData('categorias');
}

async function deleteAdminCategory(id) {
  if (!supabaseClient) return;
  await supabaseClient.from('categorias').delete().eq('id', id);
  loadAdminData('categorias');
}

// ============================================================================
// MINHA CONTA, CONFIGURAÇÕES E AJUDA
// ============================================================================
function renderAccountScreen() {
  const p = appState.profile || {};
  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center space-x-3">
        <button onclick="navigateToHomeForCurrentRole()" class="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
          <i class="fa-solid fa-arrow-left"></i>
        </button>
        <h2 class="font-bold text-lg">Minha Conta</h2>
      </div>

      <div class="p-4 space-y-4 flex-1 overflow-y-auto">
        <div class="custom-surface p-4 rounded-2xl border flex items-center space-x-3">
          <div class="w-14 h-14 rounded-full bg-itamarati-primary text-white flex items-center justify-center text-xl font-bold overflow-hidden">
            ${p.foto_url ? `<img src="${escapeHtml(p.foto_url)}" class="w-full h-full object-cover">` : escapeHtml((p.nome_completo || 'U')[0])}
          </div>
          <div>
            <h3 class="font-bold text-base">${escapeHtml(p.nome_completo || '')}</h3>
            <p class="text-xs text-zinc-500">${escapeHtml(p.email || '')}</p>
            <span class="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-emerald-100 text-itamarati-dark mt-1 inline-block">
              Perfil: ${escapeHtml(p.tipo_perfil || '')}
            </span>
          </div>
        </div>

        <div class="space-y-2">
          <h3 class="font-bold text-xs uppercase text-zinc-500">Histórico Recente</h3>
          <div id="account-history-box" class="space-y-2">
            <p class="text-xs text-zinc-500">Carregando histórico...</p>
          </div>
        </div>
      </div>
    </div>
  `;
}

async function loadAccountHistory() {
  if (!supabaseClient || !appState.profile) return;
  const box = document.getElementById('account-history-box');
  if (!box) return;

  const { data: rides } = await supabaseClient
    .from('corridas')
    .select('*')
    .or(`passageiro_id.eq.${appState.profile.id},motorista_id.eq.${appState.profile.id}`)
    .order('criado_em', { ascending: false })
    .limit(10);

  if (!rides || rides.length === 0) {
    box.innerHTML = `<p class="text-xs text-zinc-500">Nenhum registro recente encontrado.</p>`;
    return;
  }

  box.innerHTML = rides.map(r => `
    <div class="custom-surface p-3 rounded-xl border text-xs">
      <div class="flex justify-between font-bold">
        <span>${escapeHtml(r.tipo_servico)} • ${escapeHtml(r.status)}</span>
        <span class="text-itamarati-primary">${formatCurrency(r.valor_proposto)}</span>
      </div>
      <p class="text-zinc-500 truncate">${escapeHtml(r.origem_endereco)} → ${escapeHtml(r.destino_endereco)}</p>
    </div>
  `).join('');
}

function renderSettingsScreen() {
  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center space-x-3">
        <button onclick="navigateToHomeForCurrentRole()" class="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
          <i class="fa-solid fa-arrow-left"></i>
        </button>
        <h2 class="font-bold text-lg">Configurações</h2>
      </div>
      <div class="p-4 space-y-3">
        <div class="custom-surface p-4 rounded-2xl border flex items-center justify-between">
          <div>
            <h3 class="font-bold text-sm">Modo Escuro (Dark Mode)</h3>
            <p class="text-xs text-zinc-500">Alternar tema visual do aplicativo</p>
          </div>
          <button onclick="toggleDarkMode(); renderScreen();" class="px-4 py-2 rounded-xl text-xs font-bold bg-itamarati-primary text-white">
            ${appState.darkMode ? 'Desativar' : 'Ativar'}
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderHelpScreen() {
  return `
    <div class="flex-1 flex flex-col">
      <div class="p-4 bg-itamarati-dark text-white flex items-center space-x-3">
        <button onclick="navigateToHomeForCurrentRole()" class="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center">
          <i class="fa-solid fa-arrow-left"></i>
        </button>
        <h2 class="font-bold text-lg">Ajuda e Suporte</h2>
      </div>
      <div class="p-4">
        <div class="custom-surface p-4 rounded-2xl border space-y-2 text-xs">
          <h3 class="font-bold text-sm">Central de Atendimento Itamarati Conecta</h3>
          <p class="text-zinc-500 leading-relaxed">Para dúvidas sobre aprovação de cadastros, corridas, pedidos ou suporte técnico no município de Itamarati - AM, utilize os canais oficiais da administração.</p>
        </div>
      </div>
    </div>
  `;
}

// ============================================================================
// CONTROLES DE MENU, LOGOUT E MODAL SUPABASE
// ============================================================================
function toggleThreeDotsMenu() {
  document.getElementById('three-dots-dropdown').classList.toggle('hidden');
}

function closeThreeDotsMenu() {
  document.getElementById('three-dots-dropdown').classList.add('hidden');
}

function openSupabaseConfigModal() {
  const { url, key } = getSupabaseCredentials();
  document.getElementById('cfg-sb-url').value = url;
  document.getElementById('cfg-sb-key').value = key;
  document.getElementById('supabase-config-modal').classList.remove('hidden');
}

function closeSupabaseConfigModal() {
  document.getElementById('supabase-config-modal').classList.add('hidden');
}

function saveSupabaseConfig() {
  const url = document.getElementById('cfg-sb-url').value.trim();
  const key = document.getElementById('cfg-sb-key').value.trim();
  if (!url.startsWith('http') || !key) {
    showToast('Preencha uma URL e uma chave pública Anon válidas.', true);
    return;
  }
  localStorage.setItem('itamarati_sb_url', url);
  localStorage.setItem('itamarati_sb_key', key);
  closeSupabaseConfigModal();
  window.location.reload();
}

function cleanupRealtime() {
  if (supabaseClient && appState.realtimeSubscriptions.length > 0) {
    appState.realtimeSubscriptions.forEach(sub => supabaseClient.removeChannel(sub));
    appState.realtimeSubscriptions = [];
  }
}

async function logout() {
  cleanupRealtime();
  if (geoWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(geoWatchId);
    geoWatchId = null;
  }
  if (supabaseClient) {
    await supabaseClient.auth.signOut();
  }
  appState.session = null;
  appState.profile = null;
  appState.roleDetails = null;
  appState.activeRide = null;
  appState.cart = [];
  updateCartBadge();
  navigateTo('auth');
}