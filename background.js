// background.js

// Храним порты DevTools по tabId
const devToolsPorts = {};
// Храним порты от content scripts по tabId
const contentScriptPorts = {};

// Храним информацию о состоянии панелей
const panelStates = {};

// Обработка lifecycle service worker
// В Manifest V3 service worker может быть остановлен браузером
// При остановке все соединения теряются, но данные сохраняются
// При перезапуске нужно восстановить соединения

// Сохраняем состояние при остановке service worker
self.addEventListener('beforeunload', () => {
  console.debug('[background] Service worker is being stopped');
  // Порт автоматически закроется, но состояние сохранится
});

// При запуске service worker проверяем состояние
console.debug('[background] Service worker started');

// Подключаемся через порты
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'grpc-devtools-port') {
    // Это DevTools панель
    port.onMessage.addListener((message) => {
      // Игнорируем ошибки runtime.lastError
      if (chrome.runtime.lastError) {
        const errorMsg = chrome.runtime.lastError.message;
        if (errorMsg && (errorMsg.includes('message channel is closed') || 
                         errorMsg.includes('back/forward cache'))) {
          console.debug('[background] Port closed (BFCache), ignoring message');
          return;
        }
      }
      
      if (message.type === 'init') {
        const tabId = message.tabId;
        if (typeof tabId === 'number') {
          // Если для этого tabId уже есть порт, очищаем старый
          if (devToolsPorts[tabId] && devToolsPorts[tabId] !== port) {
            try {
              devToolsPorts[tabId].disconnect();
            } catch (e) {
              // Игнорируем ошибку
            }
          }
          
          // Сохраняем состояние панели
          panelStates[tabId] = {
            port,
            isActive: true,
            lastActive: Date.now()
          };

          devToolsPorts[tabId] = port;

          port.onDisconnect.addListener(() => {
            console.debug(`[background] Panel for tab ${tabId} disconnected`);
            // Удаляем порт только если это тот же порт
            if (devToolsPorts[tabId] === port) {
              handlePanelDisconnection(tabId);
            }
          });
          
          console.debug(`[background] Panel for tab ${tabId} connected/reconnected`);
        }
      } else if (message.action === 'panelClosed') {
        const tabId = message.tabId;
        if (typeof tabId === 'number' && panelStates[tabId]) {
          panelStates[tabId].isActive = false;
          console.debug(`[background] Panel for tab ${tabId} explicitly closed`);
        }
      } else if (message.action === 'ping') {
        // Ответ на ping для проверки соединения
        const tabId = message.tabId || (port.sender && port.sender.tab && port.sender.tab.id);
        if (tabId && devToolsPorts[tabId] === port) {
          // Соединение активно, обновляем время последней активности
          if (panelStates[tabId]) {
            panelStates[tabId].lastActive = Date.now();
          }
          // Отправляем ответ обратно
          try {
            port.postMessage({ action: 'pong', tabId: tabId });
            
            // КРИТИЧЕСКИ ВАЖНО: проверяем chrome.runtime.lastError сразу после postMessage
            // Предотвращаем "Unchecked runtime.lastError" предупреждения
            if (chrome.runtime.lastError) {
              const errorMsg = chrome.runtime.lastError.message;
              if (errorMsg && !errorMsg.includes('Receiving end does not exist')) {
                console.debug(`[background] Error sending pong to panel for tab ${tabId}:`, errorMsg);
              }
              // Игнорируем ошибки, так как порт может быть закрыт из-за bfcache
            }
          } catch (e) {
            // Игнорируем ошибки отправки pong
            if (e.message && !e.message.includes('chrome://')) {
              console.debug(`[background] Exception sending pong to panel for tab ${tabId}`, e.message);
            }
          }
        }
      }
    });
    
    // Обработка ошибок при отправке сообщений
    port.onDisconnect.addListener(() => {
      // Находим tabId для этого порта
      for (const [tabId, p] of Object.entries(devToolsPorts)) {
        if (p === port) {
          console.debug(`[background] Port for tab ${tabId} disconnected`);
          if (panelStates[tabId] && panelStates[tabId].port === port) {
            handlePanelDisconnection(parseInt(tabId));
          }
          break;
        }
      }
    });
  }
  else if (port.name === 'grpc-devtools-content') {
    // Это content script
    let tabId;
    try {
      tabId = port.sender?.tab?.id;
      
      // Проверяем, что tabId валиден
      if (typeof tabId !== 'number' || tabId < 0) {
        console.debug('[background] Invalid tabId from content script, closing port');
        try {
          port.disconnect();
        } catch (e) {
          // Игнорируем ошибку
        }
        return;
      }
      
      // Проверяем, что это не системный URL
      try {
        chrome.tabs.get(tabId).then(tab => {
          if (tab && tab.url && (tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-untrusted://') || tab.url.startsWith('devtools://'))) {
            console.debug(`[background] Content script from system URL ${tab.url}, closing port`);
            try {
              port.disconnect();
            } catch (e) {
              // Игнорируем ошибку
            }
          }
        }).catch(() => {
          // Вкладка может быть закрыта, это нормально
        });
      } catch (e) {
        // Игнорируем ошибки проверки вкладки
      }
    } catch (e) {
      console.debug('[background] Error getting tabId from content script', e);
      try {
        port.disconnect();
      } catch (e2) {
        // Игнорируем ошибку
      }
      return;
    }

    // Сохраняем порт content script
    if (!contentScriptPorts[tabId]) {
      contentScriptPorts[tabId] = [];
    }
    contentScriptPorts[tabId].push(port);

    port.onMessage.addListener((message) => {
      // Пересылаем сообщения от content script в DevTools
      if (message.action === 'gRPCNetworkCall') {
        const devToolsPort = devToolsPorts[tabId];
        if (devToolsPort) {
          try {
            // Проверяем, что tabId валиден и не является системным URL
            if (typeof tabId !== 'number' || tabId < 0) {
              console.debug(`[background] Invalid tabId: ${tabId}, skipping message`);
              return;
            }

            // Проверяем, что порт еще подключен
            try {
              devToolsPort.postMessage(message);
              
              // Проверяем ошибки после отправки
              if (chrome.runtime.lastError) {
                const errorMsg = chrome.runtime.lastError.message;
                if (errorMsg && (errorMsg.includes('message channel is closed') || 
                                 errorMsg.includes('back/forward cache') ||
                                 errorMsg.includes('Extension context invalidated') ||
                                 errorMsg.includes('Receiving end does not exist'))) {
                  console.debug(`[background] DevTools port for tab ${tabId} closed, message not sent: ${errorMsg}`);
                  // Не удаляем порт, так как панель может переподключиться
                } else if (errorMsg && !errorMsg.includes('Cannot access a chrome:// URL')) {
                  // Игнорируем ошибки доступа к chrome:// URL, но логируем другие
                  console.debug(`[background] Error sending message to DevTools for tab ${tabId}: ${errorMsg}`);
                }
              }
            } catch (postError) {
              // Игнорируем ошибки отправки, но не удаляем порт
              if (postError.message && !postError.message.includes('chrome://')) {
                console.debug(`[background] Failed to send message to DevTools for tab ${tabId}`, postError.message);
              }
            }
          } catch (e) {
            // Игнорируем ошибки, связанные с chrome:// URL
            if (e.message && !e.message.includes('chrome://') && !e.message.includes('chrome-untrusted://') && !e.message.includes('devtools://')) {
              if (e.message.includes('message channel is closed') ||
                  e.message.includes('Extension context invalidated')) {
                console.debug(`[background] Failed to send message to DevTools for tab ${tabId}`, e.message);
              } else {
                console.debug(`[background] Error sending message to DevTools for tab ${tabId}`, e);
              }
            }
          }
        }
      }
    });

    port.onDisconnect.addListener(() => {
      // Удаляем порт content script ТОЛЬКО ЕСЛИ он существует
      if (contentScriptPorts[tabId] && Array.isArray(contentScriptPorts[tabId])) {
        contentScriptPorts[tabId] = contentScriptPorts[tabId].filter(p => p !== port);
        if (contentScriptPorts[tabId].length === 0) {
          delete contentScriptPorts[tabId];
        }
      }

      // Проверяем, не закрыта ли панель
      if (devToolsPorts[tabId]) {
        console.debug(`[background] Content script disconnected for tab ${tabId}, but panel is still active`);
      }
    });
  }
});

// Обработчик отключения панели
function handlePanelDisconnection(tabId) {
  console.debug(`[background] Cleaning up resources for tab ${tabId}`);

  // Удаляем состояние панели
  delete panelStates[tabId];

  // Очищаем любые связанные ресурсы
  if (contentScriptPorts[tabId] && Array.isArray(contentScriptPorts[tabId])) {
    // Отправляем сигнал content script о том, что панель закрыта
    contentScriptPorts[tabId].forEach(port => {
      try {
        port.postMessage({
          action: 'panelClosed',
          tabId: tabId
        });
        
        // КРИТИЧЕСКИ ВАЖНО: проверяем chrome.runtime.lastError сразу после postMessage
        // Предотвращаем "Unchecked runtime.lastError" предупреждения
        if (chrome.runtime.lastError) {
          const errorMsg = chrome.runtime.lastError.message;
          // Игнорируем ошибки, связанные с закрытыми портами (bfcache, закрытые вкладки и т.д.)
          if (errorMsg && !errorMsg.includes('Receiving end does not exist') &&
              !errorMsg.includes('message channel is closed') &&
              !errorMsg.includes('back/forward cache')) {
            console.debug(`[background] Error notifying content script for tab ${tabId}:`, errorMsg);
          }
        }
      } catch (e) {
        // Игнорируем ошибки, связанные с закрытыми портами
        if (e.message && !e.message.includes('chrome://') &&
            !e.message.includes('message channel is closed')) {
          console.debug(`[background] Exception notifying content script for tab ${tabId}:`, e.message);
        }
      }
    });
  }

  // Удаляем записи о tabId
  delete devToolsPorts[tabId];
  delete contentScriptPorts[tabId];

  console.debug(`[background] Resources cleaned up for tab ${tabId}`);
}

// Для обратной совместимости с некоторыми сообщениями
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  try {
    const { action, target, tabId: msgTabId } = message;
    const tabId = msgTabId || (sender.tab && sender.tab.id);

    if (tabId === undefined) {
      console.warn('[background] Cannot determine tabId', message);
      return;
    }

    // Проверяем, что tabId валиден
    if (typeof tabId !== 'number' || tabId < 0) {
      console.debug(`[background] Invalid tabId: ${tabId}, skipping message`);
      return;
    }

    if (target) {
      if (target === 'panel') {
        const port = devToolsPorts[tabId];
        if (port) {
          try {
            port.postMessage(message);
            
            // КРИТИЧЕСКИ ВАЖНО: проверяем chrome.runtime.lastError сразу после postMessage
            // Предотвращаем "Unchecked runtime.lastError" предупреждения
            if (chrome.runtime.lastError) {
              const errorMsg = chrome.runtime.lastError.message;
              if (errorMsg && (errorMsg.includes('message channel is closed') || 
                               errorMsg.includes('back/forward cache') ||
                               errorMsg.includes('Extension context invalidated') ||
                               errorMsg.includes('Receiving end does not exist'))) {
                console.debug(`[background] Panel port for tab ${tabId} closed, message not sent: ${errorMsg}`);
                // Не удаляем порт, так как панель может переподключиться
              } else if (errorMsg && !errorMsg.includes('Cannot access a chrome:// URL')) {
                console.debug(`[background] Error sending message to panel for tab ${tabId}: ${errorMsg}`);
              }
              // Игнорируем другие ошибки, связанные с bfcache
            }
          } catch (e) {
            // Игнорируем ошибки отправки
            if (e.message && !e.message.includes('chrome://')) {
              console.debug(`[background] Exception sending message to panel for tab ${tabId}`, e.message);
            }
          }
        }
      } else if (target === 'content') {
        // Проверяем, что это не системный URL перед отправкой
        chrome.tabs.get(tabId).then(tab => {
          if (tab && tab.url && !tab.url.startsWith('chrome://') && !tab.url.startsWith('chrome-untrusted://') && !tab.url.startsWith('devtools://')) {
            chrome.tabs.sendMessage(tabId, message, { frameId: message.frameId }).catch((error) => {
              // Игнорируем ошибки отправки сообщений, связанные с bfcache или закрытыми вкладками
              if (error && error.message && 
                  !error.message.includes('message channel is closed') &&
                  !error.message.includes('back/forward cache') &&
                  !error.message.includes('Receiving end does not exist')) {
                console.debug(`[background] Error sending message to content script for tab ${tabId}:`, error.message);
              }
            });
          }
        }).catch(() => {
          // Игнорируем ошибки получения информации о вкладке
        });
      }
      return true;
    }
  } catch (e) {
    // Игнорируем ошибки обработки сообщений
    if (e.message && !e.message.includes('chrome://')) {
      console.debug('[background] Error handling message', e);
    }
  }
});

// Дополнительная очистка при закрытии вкладки
chrome.tabs.onRemoved.addListener((tabId) => {
  console.debug(`[background] Tab ${tabId} closed, cleaning up`);
  handlePanelDisconnection(tabId);
});

// Обработка обновления вкладки (перезагрузка страницы)
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // Если страница загружается заново, очищаем старые порты content script
  if (changeInfo.status === 'loading' && tab.url && 
      !tab.url.startsWith('chrome://') && 
      !tab.url.startsWith('chrome-untrusted://') && 
      !tab.url.startsWith('devtools://')) {
    // Очищаем порты content script для этой вкладки
    // Но НЕ удаляем порт DevTools, так как панель может остаться открытой
    if (contentScriptPorts[tabId] && Array.isArray(contentScriptPorts[tabId])) {
      contentScriptPorts[tabId].forEach(port => {
        try {
          port.disconnect();
        } catch (e) {
          // Игнорируем ошибки
        }
      });
      delete contentScriptPorts[tabId];
      console.debug(`[background] Cleared content script ports for tab ${tabId} due to page reload`);
    }
  }
});