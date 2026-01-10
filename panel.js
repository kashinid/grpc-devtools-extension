// panel.js

// === DOM Elements ===
const requestsList = document.getElementById("requests-list");
const details = document.getElementById("details");
const detailMethod = document.getElementById("detail-method");
const detailType = document.getElementById("detail-type");
const detailRequest = document.getElementById("detail-request");
const detailResponse = document.getElementById("detail-response");
const detailError = document.getElementById("detail-error");

const clearBtn = document.getElementById("clear-btn");
const captureToggle = document.getElementById("capture-toggle");
const themeToggle = document.getElementById("theme-toggle");
const themeIcon = document.getElementById("theme-icon");

const searchInput = document.getElementById("search-input");
const clearSearchBtn = document.getElementById("clear-search");
const searchPrevBtn = document.getElementById("search-prev");
const searchNextBtn = document.getElementById("search-next");
const searchCountSpan = document.getElementById("search-count");

// === ПОЛУЧАЕМ tabId ИЗ DevTools API ===
let inspectedTabId = null;
let port = null;
let contextValid = true;
let isInitializing = false;

// Попытаемся получить tabId безопасно
try {
  inspectedTabId = chrome.devtools.inspectedWindow.tabId;
} catch (e) {
  console.debug('[panel] Could not get tabId, extension context may be invalid', e);
  contextValid = false;
}

// Проверка действительности контекста расширения
function isExtensionContextValid() {
  try {
    // Проверяем базовые API Chrome
    return typeof chrome !== 'undefined' &&
      chrome.runtime &&
      typeof chrome.runtime.id === 'string' &&
      chrome.devtools &&
      chrome.devtools.inspectedWindow;
  } catch (e) {
    return false;
  }
}

// Инициализация соединения
function initConnection() {
  if (!isExtensionContextValid()) {
    console.debug('[panel] Extension context is invalid, cannot initialize connection');
    contextValid = false;
    return false;
  }

  try {
    // Очищаем старый порт, если он существует
    if (port) {
      try {
        port.disconnect();
      } catch (e) {
        // Игнорируем ошибку
      }
      port = null;
    }

    port = chrome.runtime.connect({ name: 'grpc-devtools-port' });

    // КРИТИЧЕСКИ ВАЖНО: проверяем chrome.runtime.lastError после connect
    // Предотвращаем "Unchecked runtime.lastError" предупреждения
    if (chrome.runtime.lastError) {
      const errorMsg = chrome.runtime.lastError.message;
      console.debug('[panel] Error connecting to background:', errorMsg);
      port = null;
      return false;
    }

    // Настройка обработчика сообщений
    port.onMessage.addListener(messageListener);

    // Отправляем tabId
    if (inspectedTabId === null) {
      try {
        inspectedTabId = chrome.devtools.inspectedWindow.tabId;
      } catch (e) {
        console.debug('[panel] Could not get tabId during initialization', e);
        return false;
      }
    }

    port.postMessage({ type: 'init', tabId: inspectedTabId });
    
    // КРИТИЧЕСКИ ВАЖНО: проверяем chrome.runtime.lastError после postMessage
    // Предотвращаем "Unchecked runtime.lastError" предупреждения
    if (chrome.runtime.lastError) {
      const errorMsg = chrome.runtime.lastError.message;
      if (errorMsg && (errorMsg.includes('message channel is closed') || 
                       errorMsg.includes('back/forward cache') ||
                       errorMsg.includes('Extension context invalidated'))) {
        console.debug('[panel] Port closed during initialization:', errorMsg);
        port = null;
        return false;
      }
    }
    
    console.debug('[panel] Connection initialized successfully');
    return true;
  } catch (e) {
    console.debug('[panel] Failed to initialize connection', e);
    return false;
  }
}

// === State ===
let requests = [];
let selectedId = null;
let isCapturing = true;
let requestIdCounter = 0;

let currentSearch = "";
let allHighlights = [];
let currentHighlightIndex = -1;
let isNavigating = false;
let hasSearchResults = false;
let userInitiatedSelection = false;

// Таймеры для debounce и отложенных операций
let searchDebounceTimer = null;

// === Safe JSON Stringify ===
function safeStringify(obj) {
  if (obj === undefined) return '(undefined)';
  if (obj === null) return 'null';
  if (typeof obj === 'string' && obj === "EOF") return "Stream ended (EOF)";
  if (obj === "EOF") return "Stream ended (EOF)";

  try {
    const seen = new WeakSet();
    return JSON.stringify(obj, (key, value) => {
      if (typeof value === "object" && value !== null) {
        if (seen.has(value)) {
          return '[Circular]';
        }
        seen.add(value);
      }
      return value;
    }, 2);
  } catch (e) {
    return '(invalid JSON)';
  }
}

// === JSON Syntax Highlighting ===
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function highlightJSON(jsonString) {
  if (!jsonString || typeof jsonString !== 'string') {
    return escapeHtml(String(jsonString));
  }

  // Если это не валидный JSON (например, "(undefined)" или "(нет данных)"), просто экранируем
  if (jsonString.startsWith('(') || jsonString === 'null' || jsonString === '') {
    return escapeHtml(jsonString);
  }

  try {
    // Пытаемся распарсить JSON для проверки валидности
    JSON.parse(jsonString);
  } catch (e) {
    // Если не валидный JSON, просто экранируем
    return escapeHtml(jsonString);
  }

  // Используем подход с токенами: находим все паттерны в исходном JSON
  // и строим результат по частям, не смешивая HTML с исходным текстом
  
  const tokens = [];
  
  // Функция для проверки, не перекрывается ли токен с уже добавленными
  function overlapsWithExisting(start, end) {
    return tokens.some(t => !(end <= t.start || start >= t.end));
  }
  
  // 1. Находим ключи (строки перед двоеточием)
  const keyRegex = /"([^"\\]|\\.)*"\s*:/g;
  let match;
  while ((match = keyRegex.exec(jsonString)) !== null) {
    const keyMatch = match[0].match(/^"([^"]*)"\s*:/);
    if (keyMatch && !overlapsWithExisting(match.index, match.index + match[0].length)) {
      tokens.push({
        type: 'key',
        start: match.index,
        end: match.index + match[0].length,
        key: keyMatch[1],
        fullMatch: match[0]
      });
    }
  }
  
  // 2. Находим строки (но не ключи)
  const stringRegex = /"([^"\\]|\\.)*"/g;
  const keyPositions = tokens.filter(t => t.type === 'key').map(t => ({ start: t.start, end: t.end }));
  
  while ((match = stringRegex.exec(jsonString)) !== null) {
    // Проверяем, не является ли это ключом
    const isKey = keyPositions.some(kp => 
      match.index >= kp.start && match.index + match[0].length <= kp.end
    );
    
    if (!isKey && !overlapsWithExisting(match.index, match.index + match[0].length)) {
      const stringContent = match[0].slice(1, -1); // Убираем кавычки
      tokens.push({
        type: 'string',
        start: match.index,
        end: match.index + match[0].length,
        content: stringContent,
        fullMatch: match[0]
      });
    }
  }
  
  // 3. Находим булевы значения
  const boolRegex = /\b(true|false)\b/g;
  while ((match = boolRegex.exec(jsonString)) !== null) {
    if (!overlapsWithExisting(match.index, match.index + match[0].length)) {
      tokens.push({
        type: 'boolean',
        start: match.index,
        end: match.index + match[0].length,
        content: match[0]
      });
    }
  }
  
  // 4. Находим null
  const nullRegex = /\bnull\b/g;
  while ((match = nullRegex.exec(jsonString)) !== null) {
    if (!overlapsWithExisting(match.index, match.index + match[0].length)) {
      tokens.push({
        type: 'null',
        start: match.index,
        end: match.index + match[0].length,
        content: match[0]
      });
    }
  }
  
  // 5. Находим числа
  const numberRegex = /(-?\d+\.?\d*)/g;
  while ((match = numberRegex.exec(jsonString)) !== null) {
    if (!overlapsWithExisting(match.index, match.index + match[0].length)) {
      tokens.push({
        type: 'number',
        start: match.index,
        end: match.index + match[0].length,
        content: match[0]
      });
    }
  }
  
  // Сортируем токены по позиции
  tokens.sort((a, b) => a.start - b.start);
  
  // Строим результат по частям
  let result = '';
  let lastPos = 0;
  
  tokens.forEach(token => {
    // Добавляем текст до токена (экранированный)
    if (token.start > lastPos) {
      const textBefore = jsonString.substring(lastPos, token.start);
      const escaped = escapeHtml(textBefore);
      // Подсвечиваем знаки препинания в тексте
      result += escaped.replace(/([{}[\],:])/g, '<span class="json-punctuation">$1</span>');
    }
    
    // Добавляем токен с подсветкой
    switch (token.type) {
      case 'key':
        result += `<span class="json-punctuation">"</span><span class="json-key">${escapeHtml(token.key)}</span><span class="json-punctuation">"</span><span class="json-punctuation">:</span>`;
        break;
      case 'string':
        result += `<span class="json-punctuation">"</span><span class="json-string">${escapeHtml(token.content)}</span><span class="json-punctuation">"</span>`;
        break;
      case 'boolean':
        result += `<span class="json-boolean">${escapeHtml(token.content)}</span>`;
        break;
      case 'null':
        result += '<span class="json-null">null</span>';
        break;
      case 'number':
        result += `<span class="json-number">${escapeHtml(token.content)}</span>`;
        break;
    }
    
    lastPos = token.end;
  });
  
  // Добавляем оставшийся текст
  if (lastPos < jsonString.length) {
    const textAfter = jsonString.substring(lastPos);
    const escaped = escapeHtml(textAfter);
    result += escaped.replace(/([{}[\],:])/g, '<span class="json-punctuation">$1</span>');
  }
  
  return result;
}

// === Highlight Utility ===
function highlightInElement(element, query) {
  if (!query || !element) return;
  
  // Получаем исходный текст без HTML разметки для поиска
  const text = element.textContent || element.innerText;
  if (!text) return;
  
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escapedQuery})`, 'gi');
  
  // Сохраняем текущий HTML (может содержать подсветку JSON)
  let html = element.innerHTML;
  
  // Удаляем существующие подсветки поиска
  html = html.replace(/<mark class="highlight[^"]*">/gi, '');
  html = html.replace(/<\/mark>/gi, '');
  
  // Восстанавливаем подсветку JSON и добавляем подсветку поиска
  // Используем простой подход: работаем с текстовым содержимым, но сохраняем структуру
  const tempDiv = document.createElement('div');
  tempDiv.innerHTML = html;
  
  // Функция для рекурсивного обхода и замены текста в текстовых узлах
  function processNode(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const nodeText = node.textContent;
      const matches = [...nodeText.matchAll(new RegExp(escapedQuery, 'gi'))];
      
      if (matches.length > 0) {
        const fragment = document.createDocumentFragment();
        let lastIndex = 0;
        
        matches.forEach(match => {
          // Текст до совпадения
          if (match.index > lastIndex) {
            fragment.appendChild(document.createTextNode(nodeText.substring(lastIndex, match.index)));
          }
          
          // Подсвеченное совпадение
          const mark = document.createElement('mark');
          mark.className = 'highlight';
          mark.textContent = match[0];
          fragment.appendChild(mark);
          
          lastIndex = match.index + match[0].length;
        });
        
        // Текст после последнего совпадения
        if (lastIndex < nodeText.length) {
          fragment.appendChild(document.createTextNode(nodeText.substring(lastIndex)));
        }
        
        // Заменяем текстовый узел на фрагмент
        if (node.parentNode) {
          node.parentNode.replaceChild(fragment, node);
        }
      }
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      // Рекурсивно обрабатываем дочерние узлы (создаем копию массива, так как мы изменяем DOM)
      const children = Array.from(node.childNodes);
      children.forEach(child => processNode(child));
    }
  }
  
  // Обрабатываем все узлы
  const children = Array.from(tempDiv.childNodes);
  children.forEach(child => processNode(child));
  
  element.innerHTML = tempDiv.innerHTML;
}

// === UI Functions ===
function renderList() {
  if (!contextValid) return;

  const filteredRequests = filterRequests();
  const query = currentSearch.trim().toLowerCase();

  // Обновляем флаг наличия результатов поиска
  hasSearchResults = query && filteredRequests.length > 0;

  requestsList.innerHTML = '';

  if (filteredRequests.length === 0) {
    const message = currentSearch ? 'Ничего не найдено' : 'Нет gRPC-вызовов';
    requestsList.innerHTML = `<div class="empty">${message}</div>`;
    return;
  }

  filteredRequests.forEach((req, index) => {
    const item = document.createElement("div");
    item.className = "request-item";

    // ВСЕГДА выделяем выбранный запрос, даже если он не соответствует поисковому запросу
    if (req.id === selectedId) {
      item.classList.add("selected");
    }

    const methodParts = req.method.split('/');
    const methodShort = methodParts.pop() || 'unknown';
    const serviceShort = methodParts.pop() || 'unknown';

    // Подсветка в названиях
    const methodNameEl = document.createElement('span');
    methodNameEl.className = 'method-name';
    highlightInElement(methodNameEl, query);
    methodNameEl.textContent = methodShort;

    const methodTypeEl = document.createElement('span');
    methodTypeEl.className = 'method-type';
    highlightInElement(methodTypeEl, query);
    methodTypeEl.textContent = req.methodType;

    const serviceEl = document.createElement('div');
    serviceEl.style.fontSize = '0.8em';
    serviceEl.style.color = 'var(--text-light)';
    highlightInElement(serviceEl, query);
    serviceEl.textContent = serviceShort;

    item.appendChild(methodNameEl);
    item.appendChild(methodTypeEl);
    item.appendChild(serviceEl);

    item.onclick = () => toggleRequest(req.id);
    requestsList.appendChild(item);
  });
}

function toggleRequest(id) {
  if (!contextValid) return;

  userInitiatedSelection = true; // Помечаем, что выбор инициирован пользователем

  if (selectedId === id) {
    selectedId = null;
    details.style.display = 'none';
  } else {
    selectedId = id;
    const req = requests.find(r => r.id === id);
    if (!req) return;

    detailMethod.textContent = req.method;
    detailType.textContent = req.methodType;

    // Используем подсветку JSON для вывода
    const requestStr = req.request ? safeStringify(req.request) : '(нет данных)';
    const responseStr = req.response ? safeStringify(req.response) : '(нет данных)';
    const errorStr = req.error ? safeStringify(req.error) : '(нет ошибки)';

    detailRequest.innerHTML = highlightJSON(requestStr);
    detailResponse.innerHTML = highlightJSON(responseStr);
    detailError.innerHTML = highlightJSON(errorStr);

    details.style.display = 'block';

    // Сбрасываем индекс совпадения при переключении на новый запрос
    if (!isNavigating) {
      currentHighlightIndex = 0;
    }

    // Прокручиваем к выбранному элементу для лучшей видимости
    setTimeout(() => {
      const selectedItem = document.querySelector('.request-item.selected');
      if (selectedItem) {
        selectedItem.scrollIntoView({
          block: 'nearest',
          behavior: 'smooth'
        });
      }
    }, 50);
  }

  // КРИТИЧЕСКОЕ ИСПРАВЛЕНИЕ: ВСЕГДА ОБНОВЛЯЕМ СПИСОК ПОСЛЕ ВЫБОРА ЗАПРОСА
  renderList();

  // Перезапускаем поиск только если есть активный поисковый запрос
  if (currentSearch.trim()) {
    performSearch();
  }

  // Сбрасываем флаг ПОСЛЕ ВЫПОЛНЕНИЯ ВСЕХ ОПЕРАЦИЙ
  setTimeout(() => {
    userInitiatedSelection = false;
  }, 0);
}

// === Search & Highlight ===
function performSearch() {
  if (!contextValid) return;

  const query = currentSearch.trim();
  clearHighlights();

  if (!query) {
    renderList();
    return;
  }

  // Подсветка в деталях (если есть выбранный запрос)
  if (selectedId) {
    highlightInElement(detailRequest, query);
    highlightInElement(detailResponse, query);
    highlightInElement(detailError, query);

    // Сбор совпадений для навигации
    allHighlights = Array.from(details.querySelectorAll('pre mark.highlight'));

    // Удаляем класс текущего выделения
    document.querySelectorAll('mark.highlight-current').forEach(el => {
      el.classList.remove('highlight-current');
    });

    // Добавляем класс текущему выделению
    if (currentHighlightIndex >= 0 && allHighlights[currentHighlightIndex]) {
      allHighlights[currentHighlightIndex].classList.add('highlight-current');
    }

    // Устанавливаем индекс на 0, если он был сброшен
    if (allHighlights.length > 0 && currentHighlightIndex < 0) {
      currentHighlightIndex = 0;
    }

    updateSearchCount();

    if (allHighlights.length > 0 && currentHighlightIndex >= 0) {
      scrollToCurrentHighlight();
    }
  }

  // Перерисовываем список с подсветкой
  renderList();

  // Автоматически выбираем первый запрос с совпадением ТОЛЬКО если:
  // 1. Есть поисковый запрос
  // 2. Нет навигации
  // 3. Нет выбранного запроса ИЛИ выбранный запрос не соответствует поиску
  // 4. Выбор НЕ инициирован пользователем
  if (query && !isNavigating && !userInitiatedSelection) {
    const filteredRequests = filterRequests();
    if (filteredRequests.length > 0 && (!selectedId || !hasSearchResultsForSelected())) {
      // Выбираем первый запрос с совпадением
      toggleRequest(filteredRequests[0].id);
    }
  }
}

// Проверяем, есть ли совпадения в текущем выбранном запросе
function hasSearchResultsForSelected() {
  if (!selectedId || !currentSearch.trim()) return false;
  const filteredRequests = filterRequests();
  return filteredRequests.some(req => req.id === selectedId);
}

function filterRequests() {
  if (!contextValid) return [];

  const query = currentSearch.toLowerCase().trim();
  if (!query) return requests;

  return requests.filter(req => {
    const reqStr = (req.request ? safeStringify(req.request) : '').toLowerCase();
    const resStr = (req.response ? safeStringify(req.response) : '').toLowerCase();
    const errStr = (req.error ? safeStringify(req.error) : '').toLowerCase();
    const methodStr = req.method.toLowerCase();
    return methodStr.includes(query) || reqStr.includes(query) || resStr.includes(query) || errStr.includes(query);
  });
}

function updateSearchCount() {
  if (!contextValid) return;

  searchCountSpan.textContent = allHighlights.length > 0
    ? `${currentHighlightIndex + 1}/${allHighlights.length}`
    : '0/0';
}

function scrollToCurrentHighlight() {
  if (!contextValid || currentHighlightIndex < 0 || !allHighlights[currentHighlightIndex]) return;

  allHighlights[currentHighlightIndex].scrollIntoView({
    behavior: 'smooth',
    block: 'center'
  });
}

function clearHighlights() {
  if (!contextValid) return;

  // Очищаем подсветку поиска в деталях, но сохраняем подсветку JSON
  [detailRequest, detailResponse, detailError].forEach(el => {
    if (el) {
      // Удаляем только подсветку поиска (mark.highlight), сохраняя подсветку JSON
      const html = el.innerHTML;
      const cleaned = html.replace(/<mark class="highlight[^"]*">/gi, '').replace(/<\/mark>/gi, '');
      el.innerHTML = cleaned;
    }
  });

  // Очищаем подсветку в списке
  document.querySelectorAll('.request-item .method-name, .request-item .method-type, .request-item div')
    .forEach(el => {
      if (el && el.children.length > 0) {
        el.textContent = el.textContent;
      }
    });

  allHighlights = [];
  currentHighlightIndex = -1;
  updateSearchCount();
}

// === Theme Management ===
function getStoredTheme() {
  try {
    return localStorage.getItem('grpc-devtools-theme') || 'auto';
  } catch (e) {
    return 'auto';
  }
}

function setStoredTheme(theme) {
  try {
    localStorage.setItem('grpc-devtools-theme', theme);
  } catch (e) {
    console.debug('[panel] Could not save theme preference', e);
  }
}

function applyTheme(theme) {
  const root = document.documentElement;
  root.classList.remove('theme-light', 'theme-dark');
  
  if (theme === 'light') {
    root.classList.add('theme-light');
    updateThemeIcon('dark');
  } else if (theme === 'dark') {
    root.classList.add('theme-dark');
    updateThemeIcon('light');
  } else {
    // auto - используем системные настройки
    updateThemeIcon('auto');
  }
}

function updateThemeIcon(targetTheme) {
  if (!themeIcon) return;
  
  // SVG для светлой темы (солнце)
  const sunIcon = '<path d="M12 2.25a.75.75 0 01.75.75v2.25a.75.75 0 01-1.5 0V3a.75.75 0 01.75-.75zM7.5 12a4.5 4.5 0 119 0 4.5 4.5 0 01-9 0zM18.894 6.166a.75.75 0 00-1.06-1.06l-1.591 1.59a.75.75 0 101.06 1.061l1.591-1.59zM21.75 12a.75.75 0 01-.75.75h-2.25a.75.75 0 010-1.5H21a.75.75 0 01.75.75zM17.834 18.894a.75.75 0 001.06-1.06l-1.59-1.591a.75.75 0 10-1.061 1.06l1.59 1.591zM12 18a.75.75 0 01.75.75V21a.75.75 0 01-1.5 0v-2.25A.75.75 0 0112 18zM7.758 17.303a.75.75 0 00-1.061-1.06l-1.591 1.59a.75.75 0 001.06 1.061l1.591-1.59zM6 12a.75.75 0 01-.75.75H3a.75.75 0 010-1.5h2.25A.75.75 0 016 12zM6.697 7.757a.75.75 0 001.06-1.06l-1.59-1.591a.75.75 0 00-1.061 1.06l1.59 1.591z"></path>';
  
  // SVG для темной темы (луна)
  const moonIcon = '<path d="M9.528 1.718a.75.75 0 01.162.819A8.97 8.97 0 009 6a9 9 0 009 9 8.97 8.97 0 003.463-.69.75.75 0 01.981.98 10.503 10.503 0 01-9.694 6.46c-5.799 0-10.5-4.701-10.5-10.5 0-4.368 2.667-8.112 6.46-9.694a.75.75 0 01.818.162z"></path>';
  
  // targetTheme - это тема, на которую можно переключиться
  // Если targetTheme === 'dark', значит сейчас светлая тема, показываем луну
  // Если targetTheme === 'light', значит сейчас темная тема, показываем солнце
  // Если targetTheme === 'auto', определяем текущую системную тему
  
  let isCurrentlyDark = false;
  
  if (targetTheme === 'auto') {
    // В режиме auto определяем текущую системную тему
    isCurrentlyDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  } else if (targetTheme === 'dark') {
    // Если можем переключиться на dark, значит сейчас light
    isCurrentlyDark = false;
  } else {
    // Если можем переключиться на light, значит сейчас dark
    isCurrentlyDark = true;
  }
  
  // Если сейчас темная тема, показываем солнце (для переключения на светлую)
  // Если сейчас светлая тема, показываем луну (для переключения на темную)
  if (isCurrentlyDark) {
    themeIcon.innerHTML = sunIcon;
    themeToggle.title = 'Переключить на светлую тему';
  } else {
    themeIcon.innerHTML = moonIcon;
    themeToggle.title = 'Переключить на темную тему';
  }
}

function toggleTheme() {
  const currentTheme = getStoredTheme();
  let newTheme;
  
  if (currentTheme === 'auto') {
    // Если auto, переключаемся на противоположную системной
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    newTheme = prefersDark ? 'light' : 'dark';
  } else if (currentTheme === 'light') {
    newTheme = 'dark';
  } else {
    newTheme = 'light';
  }
  
  setStoredTheme(newTheme);
  applyTheme(newTheme);
}

function initTheme() {
  const savedTheme = getStoredTheme();
  applyTheme(savedTheme);
}

// Инициализация темы при загрузке
if (themeToggle) {
  themeToggle.onclick = toggleTheme;
  initTheme();
  
  // Слушаем изменения системной темы, если выбрана auto
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (getStoredTheme() === 'auto') {
      // Просто обновляем иконку, тема применится автоматически через CSS
      updateThemeIcon('auto');
    }
  });
}

// === Controls ===
clearBtn.onclick = () => {
  if (!contextValid) return;

  requests = [];
  selectedId = null;
  details.style.display = 'none';
  renderList();

  if (isExtensionContextValid()) {
    chrome.runtime.sendMessage({ action: "clearRequests" }, (response) => {
      // КРИТИЧЕСКИ ВАЖНО: проверяем chrome.runtime.lastError после sendMessage
      // Предотвращаем "Unchecked runtime.lastError" предупреждения
      if (chrome.runtime.lastError) {
        const errorMsg = chrome.runtime.lastError.message;
        // Игнорируем ошибки, связанные с bfcache или закрытыми портами
        if (errorMsg && !errorMsg.includes('message channel is closed') &&
            !errorMsg.includes('back/forward cache') &&
            !errorMsg.includes('Receiving end does not exist')) {
          console.debug('[panel] Error sending clearRequests message:', errorMsg);
        }
      }
    });
  }
};

function updateCaptureButton() {
  if (!contextValid) return;

  captureToggle.classList.toggle("on", isCapturing);
  captureToggle.classList.toggle("off", !isCapturing);
  captureToggle.title = isCapturing ? "Перехват включён" : "Перехват выключен";
}

captureToggle.onclick = () => {
  if (!contextValid) return;

  isCapturing = !isCapturing;
  updateCaptureButton();

  if (isExtensionContextValid()) {
    chrome.runtime.sendMessage({ action: "setCapture", enabled: isCapturing }, (response) => {
      // КРИТИЧЕСКИ ВАЖНО: проверяем chrome.runtime.lastError после sendMessage
      // Предотвращаем "Unchecked runtime.lastError" предупреждения
      if (chrome.runtime.lastError) {
        const errorMsg = chrome.runtime.lastError.message;
        // Игнорируем ошибки, связанные с bfcache или закрытыми портами
        if (errorMsg && !errorMsg.includes('message channel is closed') &&
            !errorMsg.includes('back/forward cache') &&
            !errorMsg.includes('Receiving end does not exist')) {
          console.debug('[panel] Error sending setCapture message:', errorMsg);
        }
      }
    });
  }
};

// === Search Controls ===
searchInput.addEventListener("input", () => {
  if (!contextValid) return;

  currentSearch = searchInput.value;
  isNavigating = false;

  // Очищаем предыдущий таймер
  clearTimeout(searchDebounceTimer);

  // Используем debounce для поиска
  searchDebounceTimer = setTimeout(() => {
    performSearch();

    // Обновляем состояние кнопок навигации
    updateNavigationButtonsState();

    // Добавляем небольшую задержку для отрисовки
    setTimeout(() => {
      updateSearchCount();
    }, 100);
  }, 300);
});

searchInput.addEventListener("keydown", (e) => {
  if (!contextValid) return;

  if (e.key === "Escape") {
    clearSearchBtn.click();
    searchInput.blur();
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (hasSearchResults) {
      searchNextBtn.click();
    }
  }
});

clearSearchBtn.onclick = () => {
  if (!contextValid) return;

  searchInput.value = "";
  currentSearch = "";
  isNavigating = false;
  hasSearchResults = false;
  performSearch(); // Сброс + перерисовка
  updateNavigationButtonsState();
};

// Обновляем состояние кнопок навигации
function updateNavigationButtonsState() {
  if (!contextValid) return;

  const hasResults = currentSearch.trim() && hasSearchResults;

  searchPrevBtn.disabled = !hasResults;
  searchNextBtn.disabled = !hasResults;

  // Добавляем визуальное отключение
  if (!hasResults) {
    searchPrevBtn.style.opacity = "0.5";
    searchNextBtn.style.opacity = "0.5";
  } else {
    searchPrevBtn.style.opacity = "1";
    searchNextBtn.style.opacity = "1";
  }
}

searchNextBtn.onclick = () => {
  if (!contextValid || !hasSearchResults) return;

  isNavigating = true;

  if (allHighlights.length === 0) {
    const filteredRequests = filterRequests();
    if (filteredRequests.length > 0) {
      // Переходим к следующему запросу
      const currentIndex = filteredRequests.findIndex(req => req.id === selectedId);
      if (currentIndex < filteredRequests.length - 1) {
        toggleRequest(filteredRequests[currentIndex + 1].id);
      } else {
        // Вернуться к первому запросу
        toggleRequest(filteredRequests[0].id);
      }
    }
    return;
  }

  currentHighlightIndex = (currentHighlightIndex + 1) % allHighlights.length;
  updateSearchCount();
  scrollToCurrentHighlight();

  setTimeout(() => {
    isNavigating = false;
  }, 100);
};

searchPrevBtn.onclick = () => {
  if (!contextValid || !hasSearchResults) return;

  isNavigating = true;

  if (allHighlights.length === 0) {
    const filteredRequests = filterRequests();
    if (filteredRequests.length > 0) {
      // Переходим к предыдущему запросу
      const currentIndex = filteredRequests.findIndex(req => req.id === selectedId);
      if (currentIndex > 0) {
        toggleRequest(filteredRequests[currentIndex - 1].id);
      } else {
        // Перейти к последнему запросу
        toggleRequest(filteredRequests[filteredRequests.length - 1].id);
      }
    }
    return;
  }

  currentHighlightIndex = (currentHighlightIndex - 1 + allHighlights.length) % allHighlights.length;
  updateSearchCount();
  scrollToCurrentHighlight();

  setTimeout(() => {
    isNavigating = false;
  }, 100);
};

// === Message Listener ===
const messageListener = (message) => {
  if (!contextValid) return;
  
  // Обрабатываем pong-сообщения для подтверждения соединения
  if (message.action === 'pong') {
    // Соединение активно
    return;
  }
  
  if (message.action !== "gRPCNetworkCall" || !isCapturing) return;

  const data = message.data;
  const id = ++requestIdCounter;

  const request = {
    id,
    method: data.method,
    methodType: data.methodType,
    request: data.request,
    response: data.response,
    error: data.error,
    timestamp: Date.now(),
  };

  requests.push(request);

  if (requests.length > 100) {
    requests.shift();
  }

  if (!selectedId) {
    toggleRequest(id);
  } else {
    renderList();
  }
};

// === Проверка и восстановление соединения ===
let connectionCheckInterval = null;
const CONNECTION_CHECK_INTERVAL = 5000; // Проверка каждые 5 секунд

function checkAndRestoreConnection() {
  if (!contextValid) {
    console.debug('[panel] Context is not valid, cannot check connection');
    return false;
  }

  if (!isExtensionContextValid()) {
    console.debug('[panel] Extension context is invalid');
    contextValid = false;
    cleanupResources();
    return false;
  }

  // Проверяем, можем ли мы отправить сообщение
  try {
    if (port) {
      // Проверяем, что порт еще подключен, отправляя ping
      try {
        port.postMessage({ action: 'ping', tabId: inspectedTabId });
        
        // КРИТИЧЕСКИ ВАЖНО: проверяем chrome.runtime.lastError сразу после postMessage
        // Предотвращаем "Unchecked runtime.lastError" предупреждения
        if (chrome.runtime.lastError) {
          const errorMsg = chrome.runtime.lastError.message;
          if (errorMsg && (errorMsg.includes('message channel is closed') || 
                           errorMsg.includes('back/forward cache') ||
                           errorMsg.includes('Extension context invalidated'))) {
            console.debug('[panel] Port is closed (BFCache or invalidated), reconnecting...', errorMsg);
            port = null;
            return initConnection();
          }
        }
        return true;
      } catch (e) {
        // Если не можем отправить сообщение, порт закрыт
        console.debug('[panel] Port is closed, reconnecting...', e.message);
        port = null;
        return initConnection();
      }
    } else {
      // Порта нет, пытаемся создать новое соединение
      return initConnection();
    }
  } catch (e) {
    // Если ошибка связана с недействительным контекстом, помечаем контекст как недействительный
    if (e.message && e.message.includes('Extension context invalidated')) {
      console.debug('[panel] Extension context invalidated, marking as invalid');
      contextValid = false;
      cleanupResources();
      return false;
    }
    // Другие ошибки - пытаемся переподключиться
    console.debug('[panel] Error checking connection, reconnecting...', e.message);
    port = null;
    return initConnection();
  }
}

// Периодическая проверка соединения
function startConnectionCheck() {
  stopConnectionCheck();
  
  connectionCheckInterval = setInterval(() => {
    if (document.visibilityState === 'visible' && contextValid) {
      checkAndRestoreConnection();
    }
  }, CONNECTION_CHECK_INTERVAL);
}

function stopConnectionCheck() {
  if (connectionCheckInterval) {
    clearInterval(connectionCheckInterval);
    connectionCheckInterval = null;
  }
}

// Проверка, подключен ли порт
function isPortConnected(port) {
  try {
    // Проверяем, можем ли мы отправить сообщение
    port.postMessage({ action: 'check' });
    
    // КРИТИЧЕСКИ ВАЖНО: проверяем chrome.runtime.lastError сразу после postMessage
    // Предотвращаем "Unchecked runtime.lastError" предупреждения
    if (chrome.runtime.lastError) {
      const errorMsg = chrome.runtime.lastError.message;
      if (errorMsg && (errorMsg.includes('message channel is closed') || 
                       errorMsg.includes('back/forward cache') ||
                       errorMsg.includes('Extension context invalidated'))) {
        return false;
      }
    }
    return true;
  } catch (e) {
    return false;
  }
}

// === Обработчик видимости для принудительного обновления ===
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    console.debug('[panel] Panel became visible, checking connection...');

    // Проверяем и восстанавливаем соединение
    if (checkAndRestoreConnection()) {
      console.debug('[panel] Connection check successful');

      // Если соединение активно, обновим интерфейс
      if (currentSearch.trim()) {
        performSearch();
      } else {
        renderList();
      }
      
      // Запускаем периодическую проверку соединения
      startConnectionCheck();
    } else {
      console.debug('[panel] Could not restore connection');
      // Пытаемся еще раз через небольшую задержку
      setTimeout(() => {
        if (document.visibilityState === 'visible') {
          checkAndRestoreConnection();
          startConnectionCheck();
        }
      }, 1000);
    }
  } else {
    // Останавливаем проверку соединения, когда панель не видна
    stopConnectionCheck();
  }
});

// === Очистка ресурсов при закрытии панели ===
function cleanupResources() {
  console.debug('[panel] Cleaning up resources before panel closure');

  // Останавливаем проверку соединения
  stopConnectionCheck();

  // Очищаем данные
  requests = [];
  selectedId = null;
  allHighlights = [];
  currentSearch = "";

  // Сбрасываем интерфейс
  if (requestsList) {
    requestsList.innerHTML = '<div class="empty">Нет gRPC-вызовов</div>';
  }
  if (details) {
    details.style.display = 'none';
  }

  // Отписываемся от сообщений
  if (port) {
    try {
      port.onMessage.removeListener(messageListener);
      port.disconnect();
    } catch (e) {
      // Игнорируем ошибку
    }
    port = null;
  }

  // Очищаем таймеры
  clearTimeout(searchDebounceTimer);

  console.debug('[panel] Resources cleaned up successfully');
}

// === Обработка закрытия панели ===
window.addEventListener('beforeunload', cleanupResources);

// === Дополнительная защита от утечек памяти ===
window.addEventListener('unload', () => {
  // Финальная очистка
  if (port) {
    try {
      port.disconnect();
    } catch (e) {
      console.debug('[panel] Could not disconnect port', e);
    }
    port = null;
  }
  console.debug('[panel] Port disconnected');
});

// === Инициализация ===
function initPanel() {
  if (!isExtensionContextValid()) {
    console.debug('[panel] Extension context is invalid, cannot initialize');
    contextValid = false;

    // Показываем сообщение об ошибке
    if (requestsList) {
      requestsList.innerHTML = '<div class="empty">Расширение недоступно. Попробуйте обновить страницу.</div>';
    }
    return;
  }

  contextValid = true;

  // Инициализируем соединение
  if (!initConnection()) {
    console.debug('[panel] Failed to initialize connection');
    contextValid = false;

    if (requestsList) {
      requestsList.innerHTML = '<div class="empty">Не удалось подключиться к расширению. Попробуйте обновить страницу.</div>';
    }
    return;
  }

  // Инициализируем UI
  details.style.display = 'none';
  detailRequest.innerHTML = highlightJSON('(нет)');
  detailResponse.innerHTML = highlightJSON('(нет)');
  detailError.innerHTML = highlightJSON('(нет)');

  updateCaptureButton();
  performSearch();
  updateNavigationButtonsState();

  // Запускаем периодическую проверку соединения
  startConnectionCheck();

  console.debug('[panel] Panel initialized successfully');
}

// Инициализируем панель
initPanel();

// Добавляем обработчик для ошибок
window.addEventListener('error', (event) => {
  if (event.message && event.message.includes('Extension context invalidated')) {
    console.debug('[panel] Global error: Extension context invalidated');
    contextValid = false;
    cleanupResources();

    if (requestsList) {
      requestsList.innerHTML = '<div class="empty">Расширение было обновлено в фоновом режиме. Пожалуйста, перезагрузите DevTools (закройте и откройте панель заново).</div>';
    }
  }
});