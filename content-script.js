// content-script.js

// === ГЛОБАЛЬНЫЙ ОБРАБОТЧИК ОШИБОК (должен быть первым) ===
// Перехватывает ошибки "Extension context invalidated" до того, как они попадут в консоль
(function() {
  const originalErrorHandler = window.onerror;
  window.onerror = function(message, source, lineno, colno, error) {
    if (message && typeof message === 'string' && message.includes('Extension context invalidated')) {
      // Предотвращаем вывод ошибки в консоль
      return true;
    }
    // Вызываем оригинальный обработчик для других ошибок
    if (originalErrorHandler) {
      return originalErrorHandler.apply(this, arguments);
    }
    return false;
  };

  // Обработчик для unhandledrejection
  window.addEventListener('unhandledrejection', function(event) {
    if (event.reason && event.reason.message && event.reason.message.includes('Extension context invalidated')) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
  }, true);
})();

// Флаги для отслеживания состояния внедрения скриптов
let grpcWebInjectInjected = false;
let connectWebInterceptorInjected = false;
let fetchInterceptorInjected = false;

// Проверка валидности контекста расширения
function isExtensionContextValid() {
  try {
    return typeof chrome !== 'undefined' &&
           chrome.runtime &&
           typeof chrome.runtime.id === 'string' &&
           chrome.runtime.id.length > 0;
  } catch (e) {
    return false;
  }
}

// Безопасное получение URL ресурса
function getExtensionURL(path) {
  try {
    if (!isExtensionContextValid()) {
      console.debug('[content-script] Extension context invalidated, cannot get URL');
      return null;
    }
    // Дополнительная проверка перед вызовом
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') {
      console.debug('[content-script] chrome.runtime.getURL is not available');
      return null;
    }
    return chrome.runtime.getURL(path);
  } catch (e) {
    // Игнорируем ошибки "Extension context invalidated"
    if (e.message && e.message.includes('Extension context invalidated')) {
      console.debug('[content-script] Extension context invalidated during getURL');
      return null;
    }
    console.debug('[content-script] Error getting extension URL', e);
    return null;
  }
}

// === 1. Внедряем grpc-web-inject.js как внешний скрипт ===
function injectGrpcWebScript() {
  try {
    if (grpcWebInjectInjected) {
      console.debug('[content-script] grpc-web-inject.js already injected, skipping');
      return;
    }

    if (!isExtensionContextValid()) {
      console.debug('[content-script] Extension context invalidated, cannot inject grpc-web-inject.js');
      return;
    }

    const url = getExtensionURL('grpc-web-inject.js');
    if (!url) {
      console.debug('[content-script] Could not get URL for grpc-web-inject.js');
      return;
    }

    try {
      const script = document.createElement('script');
      script.src = url;
      script.onload = () => {
        try {
          script.remove();
          grpcWebInjectInjected = true;
          console.debug('[content-script] grpc-web-inject.js injected and cleaned up');
        } catch (e) {
          // Игнорируем ошибки при удалении скрипта
        }
      };
      script.onerror = (e) => {
        try {
          console.error('[content-script] Failed to load grpc-web-inject.js', e);
          grpcWebInjectInjected = false;
        } catch (e2) {
          // Игнорируем ошибки в обработчике ошибок
        }
      };
      
      const target = document.head || document.documentElement;
      if (target) {
        target.appendChild(script);
      }
    } catch (e) {
      // Игнорируем ошибки создания/добавления скрипта
      if (!e.message || !e.message.includes('Extension context invalidated')) {
        console.debug('[content-script] Error creating script element', e);
      }
      grpcWebInjectInjected = false;
    }
  } catch (e) {
    // Игнорируем все ошибки, включая "Extension context invalidated"
    if (!e.message || !e.message.includes('Extension context invalidated')) {
      console.debug('[content-script] Error in injectGrpcWebScript', e);
    }
    grpcWebInjectInjected = false;
  }
}

// === 2. Внедряем connect-web-interceptor.js ===
function injectConnectWebScript() {
  try {
    if (connectWebInterceptorInjected) {
      console.debug('[content-script] connect-web-interceptor.js already injected, skipping');
      return;
    }

    if (!isExtensionContextValid()) {
      console.debug('[content-script] Extension context invalidated, cannot inject connect-web-interceptor.js');
      return;
    }

    const url = getExtensionURL('connect-web-interceptor.js');
    if (!url) {
      console.debug('[content-script] Could not get URL for connect-web-interceptor.js');
      return;
    }

    try {
      const cs = document.createElement('script');
      cs.src = url;
      cs.onload = () => {
        try {
          cs.remove();
          connectWebInterceptorInjected = true;
          console.debug('[content-script] connect-web-interceptor.js injected and cleaned up');
        } catch (e) {
          // Игнорируем ошибки при удалении скрипта
        }
      };
      cs.onerror = (e) => {
        try {
          console.error('[content-script] Failed to load connect-web-interceptor.js', e);
          connectWebInterceptorInjected = false;
        } catch (e2) {
          // Игнорируем ошибки в обработчике ошибок
        }
      };
      
      const target = document.head || document.documentElement;
      if (target) {
        target.appendChild(cs);
      }
    } catch (e) {
      // Игнорируем ошибки создания/добавления скрипта
      if (!e.message || !e.message.includes('Extension context invalidated')) {
        console.debug('[content-script] Error creating script element', e);
      }
      connectWebInterceptorInjected = false;
    }
  } catch (e) {
    // Игнорируем все ошибки, включая "Extension context invalidated"
    if (!e.message || !e.message.includes('Extension context invalidated')) {
      console.debug('[content-script] Error in injectConnectWebScript', e);
    }
    connectWebInterceptorInjected = false;
  }
}

// === 3. Внедряем fetch-interceptor.js как резервный механизм ===
// ОТКЛЮЧЕНО: fetch-interceptor создает дубликаты запросов
// Он перехватывает на уровне fetch/XHR, что конфликтует с перехватчиками библиотек
// Оставляем функцию на случай, если понадобится включить в будущем
function injectFetchInterceptor() {
  // Отключено для предотвращения дубликатов
  return;
  
  /* Закомментировано
  if (fetchInterceptorInjected) {
    console.debug('[content-script] fetch-interceptor.js already injected, skipping');
    return;
  }

  if (!isExtensionContextValid()) {
    console.debug('[content-script] Extension context invalidated, cannot inject fetch-interceptor.js');
    return;
  }

  const url = getExtensionURL('fetch-interceptor.js');
  if (!url) {
    console.debug('[content-script] Could not get URL for fetch-interceptor.js');
    return;
  }

  const script = document.createElement('script');
  script.src = url;
  script.onload = () => {
    script.remove();
    fetchInterceptorInjected = true;
    console.debug('[content-script] fetch-interceptor.js injected and cleaned up');
  };
  script.onerror = (e) => {
    console.error('[content-script] Failed to load fetch-interceptor.js', e);
    fetchInterceptorInjected = false;
  };
  (document.head || document.documentElement).appendChild(script);
  */
}

// Внедряем скрипты при первой загрузке
injectGrpcWebScript();
injectConnectWebScript();
// injectFetchInterceptor(); // Отключено для предотвращения дубликатов

// === ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ===
// Вспомогательная функция для очистки данных перед сериализацией
function sanitizeForSerialization(obj, depth = 0, seen = new WeakSet()) {
  // Защита от бесконечной рекурсии
  if (depth > 10) {
    return '[Max depth reached]';
  }

  if (obj === undefined) return undefined;
  if (obj === null) return null;
  
  // Примитивные типы
  if (typeof obj === 'string' || typeof obj === 'number' || typeof obj === 'boolean') {
    return obj;
  }

  // КРИТИЧЕСКИ ВАЖНО: Обработка бинарных данных (protobuf)
  // ArrayBuffer, Uint8Array, и другие типизированные массивы
  if (obj instanceof ArrayBuffer) {
    return '[ArrayBuffer: ' + obj.byteLength + ' bytes]';
  }
  
  if (obj instanceof Uint8Array || 
      obj instanceof Int8Array ||
      obj instanceof Uint16Array ||
      obj instanceof Int16Array ||
      obj instanceof Uint32Array ||
      obj instanceof Int32Array ||
      obj instanceof Float32Array ||
      obj instanceof Float64Array) {
    // Это бинарные данные (вероятно protobuf)
    // Не пытаемся сериализовать как объект с числовыми ключами
    return `[${obj.constructor.name}: ${obj.length} bytes]`;
  }
  
  // Проверяем, является ли объект массивом байтов (объект с числовыми ключами)
  if (typeof obj === 'object' && !Array.isArray(obj)) {
    const keys = Object.keys(obj);
    // Если все ключи - числа и значения - числа в диапазоне 0-255, это вероятно бинарные данные
    if (keys.length > 0 && keys.every(k => /^\d+$/.test(k)) && 
        Object.values(obj).every(v => typeof v === 'number' && v >= 0 && v <= 255)) {
      return '[Binary Data: ' + keys.length + ' bytes]';
    }
  }

  // Специальные объекты
  if (obj instanceof Date) {
    return obj.toISOString();
  }
  
  if (obj instanceof RegExp) {
    return obj.toString();
  }
  
  if (obj instanceof Error) {
    return {
      name: obj.name,
      message: obj.message,
      stack: obj.stack
    };
  }

  // Защита от циклических ссылок
  if (typeof obj === 'object') {
    if (seen.has(obj)) {
      return '[Circular Reference]';
    }
    seen.add(obj);
  }

  try {
    // Массивы
    if (Array.isArray(obj)) {
      return obj.map(item => sanitizeForSerialization(item, depth + 1, seen));
    }

    // Обычные объекты
    if (typeof obj === 'object') {
      const result = {};
      for (const key in obj) {
        if (obj.hasOwnProperty(key)) {
          try {
            const value = obj[key];
            // Пропускаем функции и символы
            if (typeof value === 'function' || typeof value === 'symbol') {
              result[key] = `[${typeof value}]`;
              continue;
            }
            result[key] = sanitizeForSerialization(value, depth + 1, seen);
          } catch (e) {
            result[key] = '[Serialization Error]';
          }
        }
      }
      return result;
    }

    // Попробуем сериализовать и десериализовать
    const serialized = JSON.stringify(obj);
    return JSON.parse(serialized);
  } catch (e) {
    // Если не получается, возвращаем упрощенное представление
    try {
      return {
        _type: typeof obj,
        _constructor: obj.constructor ? obj.constructor.name : 'Unknown',
        _string: String(obj).substring(0, 100),
        _error: e.message
      };
    } catch (e2) {
      return {
        _type: typeof obj,
        _error: 'Could not serialize'
      };
    }
  }
}

// === ПОРТЫ ДЛЯ УСТОЙЧИВОЙ КОММУНИКАЦИИ ===
let devToolsPort = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 5;
let panelConnected = true; // Флаг для отслеживания состояния панели
let reconnectTimer = null;
let connectionCheckInterval = null;
const CONNECTION_CHECK_INTERVAL = 3000; // Проверка каждые 3 секунды

// === Обработчик для BFCache: подготовка к кэшированию ===
// Согласно рекомендациям Chrome: https://developer.chrome.com/blog/bfcache-extension-messaging-changes
// Обработчик pagehide с persisted: true означает, что страница будет сохранена в bfcache
window.addEventListener('pagehide', (event) => {
  if (event.persisted) {
    console.debug('[content-script] Page will be cached in BFCache, preparing...');
    
    // Останавливаем периодическую проверку соединения перед заморозкой
    stopConnectionCheck();
    
    // Очищаем таймеры переподключения
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    
    // Закрываем порт аккуратно (Chrome автоматически закроет, но мы делаем это явно)
    if (devToolsPort) {
      try {
        devToolsPort.disconnect();
      } catch (e) {
        // Игнорируем ошибки отключения при переходе в bfcache
      }
      devToolsPort = null;
    }
    
    // Устанавливаем флаг, что страница переходит в bfcache
    panelConnected = false;
    
    console.debug('[content-script] Page prepared for BFCache');
  }
});

// === Обработчик для BFCache: восстановление из кэша ===
// Согласно рекомендациям Chrome и Page Lifecycle API
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    console.debug('[content-script] Page restored from BFCache, reconnecting...');
    
    // Проверяем, была ли страница выброшена из памяти (более серьезная ситуация, чем просто bfcache)
    // Согласно Page Lifecycle API: https://developer.chrome.com/docs/web-platform/page-lifecycle-api
    if (document.wasDiscarded) {
      console.debug('[content-script] Page was discarded from memory, performing full reinitialization...');
      // При wasDiscarded страница была полностью выброшена из памяти,
      // поэтому нужно более тщательная переинициализация
      // Content script уже перезапустится, но мы убеждаемся, что все правильно
    }

    // Проверяем валидность контекста перед любыми операциями
    if (!isExtensionContextValid()) {
      console.debug('[content-script] Extension context invalidated, skipping BFCache recovery');
      return;
    }

    // Сбрасываем состояние подключения
    panelConnected = true;
    reconnectAttempts = 0;

    // Сбрасываем флаги перехватчиков, чтобы они могли быть установлены заново
    // Используем более безопасный подход с проверкой на каждый шаг
    try {
      if (typeof window === 'undefined' || !window) {
        return; // Выходим раньше, если window недоступен
      }
    } catch (e) {
      return; // Если даже проверка window вызывает ошибку, выходим
    }

    // Безопасно удаляем флаги по одному
    const flagsToDelete = [
      '__GRPCWEB_DEVTOOLS_HOOKED__',
      '__CONNECT_RPC_DEVTOOLS_HOOKED__',
      '__FETCH_INTERCEPTOR_HOOKED__'
    ];

    flagsToDelete.forEach(flag => {
      try {
        if (window && window[flag] !== undefined) {
          delete window[flag];
        }
      } catch (e) {
        // Полностью игнорируем все ошибки, включая "Extension context invalidated"
      }
    });

    // Сбрасываем флаги внедрения, чтобы скрипты были внедрены заново
    grpcWebInjectInjected = false;
    connectWebInterceptorInjected = false;
    fetchInterceptorInjected = false;

    // Пересоздаем порт (он был закрыт при pagehide или при заморозке)
    if (devToolsPort) {
      try {
        devToolsPort.disconnect();
      } catch (e) {
        // Игнорируем ошибки отключения
      }
      devToolsPort = null;
    }

    // Функция для восстановления после bfcache
    function restoreAfterBFCache() {
      // Пытаемся переподключиться только если контекст валиден
      if (isExtensionContextValid()) {
        connectToDevTools();
      }

      // ВСЕГДА перезапускаем скрипты после BFCache (только если контекст валиден)
      // Используем небольшую задержку, чтобы убедиться, что страница полностью восстановлена
      if (isExtensionContextValid()) {
        // Внедряем скрипты сразу, но также проверяем через небольшую задержку
        injectGrpcWebScript();
        injectConnectWebScript();
        // injectFetchInterceptor(); // Отключено для предотвращения дубликатов
        
        // Дополнительная проверка через небольшую задержку для надежности
        // Это помогает перехватить запросы, которые могут прийти сразу после восстановления
        setTimeout(() => {
          if (isExtensionContextValid()) {
            if (!grpcWebInjectInjected) {
              console.debug('[content-script] Reinjecting grpc-web-inject after BFCache delay');
              injectGrpcWebScript();
            }
            if (!connectWebInterceptorInjected) {
              console.debug('[content-script] Reinjecting connect-web-interceptor after BFCache delay');
              injectConnectWebScript();
            }
          }
        }, 100);
      }

      // Повторно регистрируем обработчик сообщений
      try {
        window.removeEventListener('message', handleMessageEvent);
        window.addEventListener('message', handleMessageEvent, false);
      } catch (e) {
        // Если removeEventListener не сработал, просто добавляем новый
        window.addEventListener('message', handleMessageEvent, false);
      }
      
      // Запускаем периодическую проверку соединения
      startConnectionCheck();
    }
    
    // Восстанавливаем сразу, но также используем requestIdleCallback если доступен
    // для более плавного восстановления
    if (typeof requestIdleCallback !== 'undefined') {
      requestIdleCallback(restoreAfterBFCache, { timeout: 500 });
    } else {
      // Fallback для браузеров без requestIdleCallback
      restoreAfterBFCache();
    }
  }
});

// === Page Lifecycle API: обработка событий freeze и resume ===
// Согласно Page Lifecycle API: https://developer.chrome.com/docs/web-platform/page-lifecycle-api
// Эти события дополняют pageshow/pagehide и помогают отслеживать состояние страницы
document.addEventListener('freeze', () => {
  console.debug('[content-script] Page frozen (entering BFCache or similar state)');
  
  // Останавливаем активные проверки и таймеры
  stopConnectionCheck();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  
  // Закрываем порт при заморозке (Chrome может закрыть его автоматически, но делаем явно)
  if (devToolsPort) {
    try {
      devToolsPort.disconnect();
    } catch (e) {
      // Игнорируем ошибки отключения при заморозке
    }
    devToolsPort = null;
  }
  // Всегда сбрасываем флаг подключения при заморозке
  panelConnected = false;
});

document.addEventListener('resume', () => {
  console.debug('[content-script] Page resumed (from frozen state)');
  
  // Проверяем валидность контекста перед восстановлением
  if (!isExtensionContextValid()) {
    console.debug('[content-script] Extension context invalidated, skipping resume');
    return;
  }
  
  // Восстанавливаем соединение при разморозке
  // Используем небольшую задержку, чтобы убедиться, что страница полностью восстановлена
  setTimeout(() => {
    if (isExtensionContextValid() && document.visibilityState === 'visible') {
      checkAndReconnect();
      
      // Проверяем и переустанавливаем перехватчики при необходимости
      if (!grpcWebInjectInjected || !connectWebInterceptorInjected) {
        console.debug('[content-script] Reinjecting scripts after resume');
        if (!grpcWebInjectInjected) {
          injectGrpcWebScript();
        }
        if (!connectWebInterceptorInjected) {
          injectConnectWebScript();
        }
      }
      
      startConnectionCheck();
    }
  }, 50);
});

// Добавляем обработчик для visibilitychange
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    console.debug('[content-script] Page became visible, checking connection...');

    // Всегда проверяем и восстанавливаем соединение при возврате на страницу
    checkAndReconnect();

    // Проверяем, что перехватчики все еще активны
    // Если флаги установлены, но скрипты могли быть потеряны, переустанавливаем
    const needsReinjection = 
      (window.__GRPCWEB_DEVTOOLS_HOOKED__ && !grpcWebInjectInjected) ||
      (window.__CONNECT_RPC_DEVTOOLS_HOOKED__ && !connectWebInterceptorInjected) ||
      (!window.__GRPCWEB_DEVTOOLS_HOOKED__ && !window.__CONNECT_RPC_DEVTOOLS_HOOKED__);

    if (needsReinjection) {
      console.debug('[content-script] Interceptors may be lost, reinjecting...');
      // Сбрасываем флаги для переустановки
      try {
        if (window.__GRPCWEB_DEVTOOLS_HOOKED__) {
          delete window.__GRPCWEB_DEVTOOLS_HOOKED__;
        }
        if (window.__CONNECT_RPC_DEVTOOLS_HOOKED__) {
          delete window.__CONNECT_RPC_DEVTOOLS_HOOKED__;
        }
      } catch (e) {
        // Игнорируем ошибки
      }
      grpcWebInjectInjected = false;
      connectWebInterceptorInjected = false;
    }

    // Перезапускаем скрипты, если они были удалены или потеряны (только если контекст валиден)
    if (isExtensionContextValid()) {
      if (!grpcWebInjectInjected) {
        injectGrpcWebScript();
      }
      if (!connectWebInterceptorInjected) {
        injectConnectWebScript();
      }
      // injectFetchInterceptor(); // Отключено для предотвращения дубликатов
    }
    
    // Запускаем периодическую проверку соединения
    startConnectionCheck();
  } else {
    // Останавливаем проверку соединения, когда страница не видна
    stopConnectionCheck();
  }
});

// Функция для проверки и переподключения
function checkAndReconnect() {
  // Проверяем валидность контекста перед проверкой соединения
  if (!isExtensionContextValid()) {
    console.debug('[content-script] Extension context invalidated, cannot check connection');
    panelConnected = false;
    devToolsPort = null;
    stopConnectionCheck();
    return;
  }

  // Проверяем, нужно ли переподключение
  if (!devToolsPort || !panelConnected) {
    console.debug('[content-script] Connection lost, attempting to reconnect...');
    
    if (devToolsPort) {
      try {
        devToolsPort.disconnect();
      } catch (e) {
        // Игнорируем ошибки отключения
        console.debug('[content-script] Error disconnecting port', e);
      }
      devToolsPort = null;
    }

    reconnectAttempts = 0;
    if (isExtensionContextValid()) {
      connectToDevTools();
    }
  } else {
    // Проверяем, работает ли порт
    try {
      if (isExtensionContextValid() && devToolsPort) {
        devToolsPort.postMessage({ action: 'ping' });
        
        // КРИТИЧЕСКИ ВАЖНО: проверяем chrome.runtime.lastError сразу после postMessage
        // Если порт закрыт из-за bfcache, Chrome устанавливает lastError, но не выбрасывает исключение
        if (chrome.runtime.lastError) {
          const errorMsg = chrome.runtime.lastError.message;
          if (errorMsg && (errorMsg.includes('message channel is closed') || 
                           errorMsg.includes('back/forward cache') ||
                           errorMsg.includes('Extension context invalidated'))) {
            console.debug('[content-script] Port closed (BFCache or invalidated) during ping check');
            panelConnected = false;
            devToolsPort = null;
            stopConnectionCheck();
            
            // Переподключаемся, если страница видима
            if (document.visibilityState === 'visible' && isExtensionContextValid()) {
              connectToDevTools();
            }
            return;
          }
          // Игнорируем другие ошибки, но не выбрасываем их дальше
        }
      }
    } catch (e) {
      // Обрабатываем ошибки, связанные с недействительным контекстом
      if (e.message && e.message.includes('Extension context invalidated')) {
        console.debug('[content-script] Extension context invalidated during ping');
        panelConnected = false;
        devToolsPort = null;
        stopConnectionCheck();
        return;
      }
      console.debug('[content-script] Port check failed, reconnecting...', e);
      panelConnected = false;
      devToolsPort = null;
      reconnectAttempts = 0;
      if (isExtensionContextValid()) {
        connectToDevTools();
      }
    }
  }
}

// Периодическая проверка соединения
function startConnectionCheck() {
  stopConnectionCheck();
  
  connectionCheckInterval = setInterval(() => {
    // Проверяем валидность контекста перед проверкой соединения
    if (!isExtensionContextValid()) {
      console.debug('[content-script] Extension context invalidated, stopping connection check');
      stopConnectionCheck();
      panelConnected = false;
      devToolsPort = null;
      return;
    }
    
    if (document.visibilityState === 'visible') {
      checkAndReconnect();
    }
  }, CONNECTION_CHECK_INTERVAL);
}

function stopConnectionCheck() {
  if (connectionCheckInterval) {
    clearInterval(connectionCheckInterval);
    connectionCheckInterval = null;
  }
}

function connectToDevTools() {
  // Очищаем предыдущий таймер переподключения
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  try {
    // Проверяем, не закрыт ли контекст расширения
    if (!isExtensionContextValid()) {
      console.debug('[content-script] Extension context invalidated, cannot connect');
      panelConnected = false;
      return;
    }

    // Создаем порт для коммуникации с background
    devToolsPort = chrome.runtime.connect({ name: 'grpc-devtools-content' });

    // КРИТИЧЕСКИ ВАЖНО: проверяем chrome.runtime.lastError сразу после connect
    // Предотвращаем "Unchecked runtime.lastError" предупреждения
    if (chrome.runtime.lastError) {
      const errorMsg = chrome.runtime.lastError.message;
      console.debug('[content-script] Error connecting to background:', errorMsg);
      devToolsPort = null;
      panelConnected = false;
      return;
    }

    // Обработчик отключения
    devToolsPort.onDisconnect.addListener(() => {
      console.debug('[content-script] DevTools port disconnected');
      
      // Проверяем причину отключения
      if (chrome.runtime.lastError) {
        const errorMsg = chrome.runtime.lastError.message;
        if (errorMsg && (errorMsg.includes('message channel is closed') || 
                         errorMsg.includes('back/forward cache') ||
                         errorMsg.includes('Extension context invalidated'))) {
          console.debug('[content-script] Port closed, will reconnect when page becomes visible');
        }
      }
      
      devToolsPort = null;
      panelConnected = false;

      // Проверяем, видима ли страница перед переподключением
      if (document.visibilityState === 'visible') {
        // Попытка переподключения с экспоненциальной задержкой
        if (reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
          reconnectAttempts++;
          const delay = Math.min(500 * Math.pow(2, reconnectAttempts - 1), 5000);
          console.debug(`[content-script] Attempting to reconnect (${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS}) in ${delay}ms`);
          reconnectTimer = setTimeout(() => {
            connectToDevTools();
          }, delay);
        } else {
          // Сбрасываем счетчик после задержки для повторных попыток
          reconnectTimer = setTimeout(() => {
            reconnectAttempts = 0;
            if (document.visibilityState === 'visible') {
              connectToDevTools();
            }
          }, 10000);
        }
      }
    });

    // Сброс счетчика попыток при успешном подключении
    reconnectAttempts = 0;
    panelConnected = true;
    console.debug('[content-script] Connected to DevTools');
    
    // Запускаем периодическую проверку соединения
    startConnectionCheck();
  } catch (error) {
    console.debug('[content-script] Failed to connect to DevTools', error);
    panelConnected = false;
    devToolsPort = null;
    
    // Попытка переподключения при ошибке
    if (reconnectAttempts < MAX_RECONNECT_ATTEMPTS && document.visibilityState === 'visible') {
      reconnectAttempts++;
      const delay = Math.min(1000 * Math.pow(2, reconnectAttempts - 1), 5000);
      reconnectTimer = setTimeout(() => {
        connectToDevTools();
      }, delay);
    }
  }
}

// Инициируем подключение
connectToDevTools();

// Запускаем периодическую проверку соединения при загрузке
startConnectionCheck();

// === ДЕДУПЛИКАЦИЯ ЗАПРОСОВ ===
// Храним идентификаторы уже обработанных запросов
// Используем Map для хранения с временными метками для очистки
const processedRequests = new Map();
const REQUEST_DEDUP_WINDOW = 10000; // 10 секунд для очистки старых запросов
const MAX_PROCESSED_REQUESTS = 500; // Максимальное количество запросов в памяти

// Очистка старых запросов
setInterval(() => {
  const now = Date.now();
  // Удаляем запросы старше REQUEST_DEDUP_WINDOW
  for (const [key, timestamp] of processedRequests.entries()) {
    if (now - timestamp > REQUEST_DEDUP_WINDOW) {
      processedRequests.delete(key);
    }
  }
  
  // Если все еще слишком много запросов, очищаем самые старые
  if (processedRequests.size > MAX_PROCESSED_REQUESTS) {
    const sorted = Array.from(processedRequests.entries()).sort((a, b) => a[1] - b[1]);
    const toDelete = sorted.slice(0, sorted.length - MAX_PROCESSED_REQUESTS);
    toDelete.forEach(([key]) => processedRequests.delete(key));
  }
}, REQUEST_DEDUP_WINDOW);

// Генерация уникального идентификатора запроса
// НЕ используем timestamp, чтобы один и тот же запрос от разных перехватчиков имел одинаковый ID
function generateRequestId(method, data, isResponse = false) {
  if (!method) return null;
  
  // Создаем идентификатор на основе метода и данных (без времени)
  let dataHash = '';
  
  if (data) {
    try {
      // Для бинарных данных используем специальный маркер
      if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
        dataHash = `_binary_${data.byteLength || data.length}`;
      } else if (typeof data === 'object') {
        // Проверяем, не является ли это бинарными данными (объект с числовыми ключами)
        const keys = Object.keys(data);
        if (keys.length > 0 && keys.every(k => /^\d+$/.test(k))) {
          dataHash = `_binary_${keys.length}`;
        } else {
          // Для обычных объектов создаем хеш
          const str = JSON.stringify(data);
          // Используем только первые 200 символов для хеша
          dataHash = `_${str.substring(0, 200)}`;
        }
      } else {
        dataHash = `_${String(data).substring(0, 200)}`;
      }
    } catch (e) {
      // Если не можем сериализовать, используем тип
      dataHash = `_${typeof data}`;
    }
  }
  
  // Добавляем маркер для ответов, чтобы запрос и ответ не считались дубликатами
  const typeMarker = isResponse ? '_response' : '_request';
  
  return `${method}${typeMarker}${dataHash}`;
}

// === 3. ОБНОВЛЕННЫЙ обработчик сообщений ===
function handleMessageEvent(event) {
  // Проверяем источник: только из той же страницы
  if (event.source !== window) return;

  // Фильтруем по типу сообщения
  if (event.data?.type !== '__GRPCWEB_DEVTOOLS__') return;

  const timestamp = Date.now();
  const method = event.data.method;
  const hasRequest = !!event.data.request;
  const hasResponse = !!event.data.response;
  const hasError = !!event.data.error;

  // Генерируем идентификаторы для запроса и ответа отдельно
  // Это позволяет избежать дублирования, когда один перехватчик ловит запрос, а другой - ответ
  let requestId = null;
  let responseId = null;
  
  if (hasRequest) {
    requestId = generateRequestId(method, event.data.request, false);
  }
  
  if (hasResponse) {
    responseId = generateRequestId(method, event.data.response, true);
  }
  
  if (hasError) {
    // Для ошибок используем отдельный идентификатор
    responseId = generateRequestId(method, event.data.error, true);
  }

  // Проверяем дубликаты
  // Если это запрос и мы его уже обработали - пропускаем
  if (requestId && processedRequests.has(requestId)) {
    console.debug('[content-script] Duplicate request detected, skipping', method);
    return;
  }
  
  // Если это ответ и мы его уже обработали - пропускаем
  if (responseId && processedRequests.has(responseId)) {
    console.debug('[content-script] Duplicate response detected, skipping', method);
    return;
  }
  
  // Дополнительная проверка: если метод одинаковый и данные очень похожи (в пределах 100мс)
  // это может быть дубликат от другого перехватчика
  if (method) {
    const recentRequests = Array.from(processedRequests.entries())
      .filter(([_, ts]) => timestamp - ts < 100) // Запросы за последние 100мс
      .map(([id, _]) => id);
    
    // Проверяем, нет ли похожего запроса с тем же методом
    const similarRequest = recentRequests.find(id => {
      if (!id) return false;
      // Извлекаем метод из ID (формат: method_type_data)
      const methodFromId = id.split('_')[0];
      return methodFromId === method;
    });
    
    if (similarRequest) {
      console.debug('[content-script] Similar request detected within 100ms, likely duplicate, skipping', method);
      return;
    }
  }

  // Добавляем в обработанные с временной меткой
  if (requestId) {
    processedRequests.set(requestId, timestamp);
  }
  if (responseId) {
    processedRequests.set(responseId, timestamp);
  }

  // КРИТИЧЕСКИ ВАЖНО: очищаем данные перед отправкой
  let cleanData;
  try {
    cleanData = {
      method: String(event.data.method || ''),
      methodType: String(event.data.methodType || ''),
      request: sanitizeForSerialization(event.data.request),
      response: sanitizeForSerialization(event.data.response),
      error: sanitizeForSerialization(event.data.error),
      timestamp: timestamp,
      requestId: requestId // Добавляем идентификатор для отслеживания
    };
    
    // Дополнительная проверка сериализуемости
    JSON.stringify(cleanData);
  } catch (e) {
    console.debug('[content-script] Failed to sanitize data, using fallback', e);
    // Используем упрощенную версию данных
    cleanData = {
      method: String(event.data.method || ''),
      methodType: String(event.data.methodType || ''),
      request: event.data.request ? '[Complex Object]' : undefined,
      response: event.data.response ? '[Complex Object]' : undefined,
      error: event.data.error ? '[Complex Object]' : undefined,
      timestamp: timestamp,
      requestId: requestId
    };
  }

  // Проверяем валидность контекста перед отправкой
  if (!isExtensionContextValid()) {
    console.debug('[content-script] Extension context invalidated, cannot send message');
    panelConnected = false;
    devToolsPort = null;
    return;
  }

  // Отправляем через порт, если он доступен и панель подключена
  if (devToolsPort && panelConnected) {
    try {
      const message = {
        action: 'gRPCNetworkCall',
        target: 'panel',
        data: cleanData
      };
      
      // Финальная проверка перед отправкой
      JSON.stringify(message);
      
      devToolsPort.postMessage(message);
      
      // Проверяем ошибки после отправки
      if (chrome.runtime.lastError) {
        const errorMsg = chrome.runtime.lastError.message;
        if (errorMsg && (errorMsg.includes('message channel is closed') || 
                         errorMsg.includes('back/forward cache') ||
                         errorMsg.includes('Extension context invalidated'))) {
          console.debug('[content-script] Port closed (BFCache or invalidated), reconnecting...');
          panelConnected = false;
          devToolsPort = null;
          
          // Переподключаемся, если страница видима и контекст валиден
          if (document.visibilityState === 'visible' && isExtensionContextValid()) {
            connectToDevTools();
          }
          return;
        }
      }
    } catch (error) {
      // Игнорируем ошибку, связанную с BFCache или недействительным контекстом
      if (error.message && (error.message.includes('message channel is closed') ||
                            error.message.includes('back/forward cache') ||
                            error.message.includes('Extension context invalidated'))) {
        console.debug('[content-script] Port closed due to BFCache or invalidated context, reconnecting...');
        panelConnected = false;
        devToolsPort = null;
        
        // Переподключаемся, если страница видима и контекст валиден
        if (document.visibilityState === 'visible' && isExtensionContextValid()) {
          connectToDevTools();
        }
        return;
      }
      console.debug('[content-script] Failed to send message via port', error);
      devToolsPort = null;
      panelConnected = false;
      
      // Переподключаемся, если страница видима и контекст валиден
      if (document.visibilityState === 'visible' && isExtensionContextValid()) {
        connectToDevTools();
      }
    }
  } else {
    // Если порт недоступен, пытаемся переподключиться
    if (!devToolsPort && document.visibilityState === 'visible' && isExtensionContextValid()) {
      connectToDevTools();
    }
  }
}

// === Обработчик сообщений от background ===
function handleBackgroundMessage(message) {
  if (message.action === 'panelClosed') {
    panelConnected = false;
    console.debug('[content-script] DevTools panel closed, resources will be cleaned up');
  }
}

// Подписываемся на сообщения
window.addEventListener('message', handleMessageEvent, false);

// Подписываемся на сообщения от background
if (isExtensionContextValid()) {
  try {
    chrome.runtime.onMessage.addListener(handleBackgroundMessage);
  } catch (e) {
    console.debug('[content-script] Could not add message listener', e);
  }
}

// Дополнительный обработчик ошибок (основной уже установлен в начале файла)
// Этот обработчик используется для очистки состояния при ошибках
window.addEventListener('error', (event) => {
  if (event.message && typeof event.message === 'string' && event.message.includes('Extension context invalidated')) {
    // Сбрасываем флаги, чтобы при следующей загрузке все переинициализировалось
    try {
      panelConnected = false;
      devToolsPort = null;
      stopConnectionCheck();
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    } catch (e) {
      // Игнорируем ошибки при очистке
    }
    // Предотвращаем вывод ошибки в консоль (основной обработчик уже это сделал)
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
}, true);

// === Очистка при разгрузке страницы ===
window.addEventListener('beforeunload', () => {
  stopConnectionCheck();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (!panelConnected) {
    // Если панель уже закрыта, можно выполнить дополнительную очистку
    console.debug('[content-script] Page unloading with closed panel, cleaning up');
  }
});