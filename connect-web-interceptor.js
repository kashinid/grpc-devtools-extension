// connect-web-interceptor.js
// Перехватывает запросы от @connectrpc/connect-web

(() => {
  if (window.__CONNECT_RPC_DEVTOOLS_HOOKED__) return;
  window.__CONNECT_RPC_DEVTOOLS_HOOKED__ = true;

  const POST_TYPE = "__GRPCWEB_DEVTOOLS__";

  // Сохраняем оригинальные методы
  const originalTransportUnary = window.createTransport?.prototype?.unary;
  const originalTransportStream = window.createTransport?.prototype?.stream;

  // Если нет глобального createTransport, попробуем перехватить через замену модуля (редкий случай)
  const wrapTransport = (transport) => {
    if (transport.__DEVTOOLS_WRAPPED__) return transport;
    transport.__DEVTOOLS_WRAPPED__ = true;

    const originalUnary = transport.unary;
    const originalStream = transport.stream;

    transport.unary = function (service, method, ...args) {
      const request = args[0]?.message;

      // Логируем запрос
      logRequest({
        method: `${service.typeName}/${method.name}`,
        methodType: "unary",
        request: serializeMessage(request),
      });

      const promise = originalUnary.call(this, service, method, ...args);

      promise
        .then((response) => {
          logResponse({
            method: `${service.typeName}/${method.name}`,
            methodType: "unary",
            response: serializeMessage(response.message),
          });
        })
        .catch((error) => {
          logError({
            method: `${service.typeName}/${method.name}`,
            methodType: "unary",
            error: {
              code: error.code,
              message: error.message,
            },
          });
        });

      return promise;
    };

    transport.stream = function (service, method, ...args) {
      const request = args[0]?.message;

      logRequest({
        method: `${service.typeName}/${method.name}`,
        methodType: "server_streaming",
        request: serializeMessage(request),
      });

      const stream = originalStream.call(this, service, method, ...args);

      const originalEmit = stream.emit;
      stream.emit = function (event, data) {
        if (event === "message") {
          logResponse({
            method: `${service.typeName}/${method.name}`,
            methodType: "server_streaming",
            response: serializeMessage(data),
          });
        } else if (event === "error") {
          logError({
            method: `${service.typeName}/${method.name}`,
            methodType: "server_streaming",
            error: {
              code: data.code,
              message: data.message,
            },
          });
        }
        return originalEmit.call(this, event, data);
      };

      return stream;
    };

    return transport;
  };

  // Оборачиваем createTransport, если он есть
  if (typeof window.createTransport === 'function') {
    const originalCreate = window.createTransport;
    window.createTransport = function (options) {
      const transport = originalCreate(options);
      return wrapTransport(transport);
    };
  }

  // Автоматическое обнаружение и перехват транспортов
  // Периодически проверяем наличие новых транспортов, которые не были перехвачены
  const autoHookInterval = setInterval(() => {
    try {
      // Ищем транспорты в различных местах
      const possibleTransports = [];
      
      // Проверяем window на наличие транспортов
      for (const key in window) {
        try {
          const obj = window[key];
          if (obj && typeof obj === 'object' && 
              typeof obj.unary === 'function' && 
              typeof obj.stream === 'function' &&
              !obj.__DEVTOOLS_WRAPPED__) {
            possibleTransports.push(obj);
          }
        } catch (e) {
          // Игнорируем ошибки доступа к свойствам
        }
      }
      
      // Перехватываем найденные транспорты
      possibleTransports.forEach(transport => {
        if (wrapTransport(transport)) {
          console.debug('[connect-web-interceptor] Auto-hooked transport');
        }
      });
    } catch (e) {
      // Игнорируем ошибки
    }
  }, 2000); // Проверяем каждые 2 секунды

  // Останавливаем проверку при выгрузке страницы
  window.addEventListener('beforeunload', () => {
    clearInterval(autoHookInterval);
  });

  // Универсальный логгер
  function logRequest({ method, methodType, request }) {
    window.postMessage(
      {
        type: POST_TYPE,
        method,
        methodType,
        request,
      },
      "*"
    );
  }

  function logResponse({ method, methodType, response }) {
    window.postMessage(
      {
        type: POST_TYPE,
        method,
        methodType,
        response,
      },
      "*"
    );
  }

  function logError({ method, methodType, error }) {
    window.postMessage(
      {
        type: POST_TYPE,
        method,
        methodType,
        error,
      },
      "*"
    );
  }

  // Универсальная сериализация сообщения
  function serializeMessage(msg) {
    if (!msg) return undefined;
    
    // Обработка бинарных данных
    if (msg instanceof ArrayBuffer) {
      return '[ArrayBuffer: ' + msg.byteLength + ' bytes]';
    }
    
    if (msg instanceof Uint8Array || 
        msg instanceof Int8Array ||
        msg instanceof Uint16Array ||
        msg instanceof Int16Array ||
        msg instanceof Uint32Array ||
        msg instanceof Int32Array ||
        msg instanceof Float32Array ||
        msg instanceof Float64Array) {
      return '[' + msg.constructor.name + ': ' + msg.length + ' bytes]';
    }
    
    // Проверяем, является ли объект массивом байтов (объект с числовыми ключами)
    if (typeof msg === 'object' && !Array.isArray(msg) && msg !== null) {
      const keys = Object.keys(msg);
      // Если все ключи - числа и значения - числа в диапазоне 0-255, это вероятно бинарные данные
      if (keys.length > 0 && keys.every(k => /^\d+$/.test(k)) && 
          Object.values(msg).every(v => typeof v === 'number' && v >= 0 && v <= 255)) {
        return '[Binary Data: ' + keys.length + ' bytes]';
      }
    }
    
    // Стандартная обработка
    if (typeof msg.toObject === 'function') {
      const obj = msg.toObject();
      // Рекурсивно обрабатываем вложенные объекты
      return sanitizeObject(obj);
    }
    
    if (typeof msg === 'object' && msg !== null) {
      return sanitizeObject({ ...msg });
    }
    
    return msg;
  }
  
  // Рекурсивная очистка объекта от бинарных данных
  function sanitizeObject(obj, depth = 0) {
    if (depth > 5) return '[Max depth]';
    if (!obj || typeof obj !== 'object') return obj;
    
    if (Array.isArray(obj)) {
      return obj.map(item => sanitizeObject(item, depth + 1));
    }
    
    const result = {};
    for (const key in obj) {
      if (obj.hasOwnProperty(key)) {
        const value = obj[key];
        
        // Обработка бинарных данных
        if (value instanceof ArrayBuffer) {
          result[key] = '[ArrayBuffer: ' + value.byteLength + ' bytes]';
        } else if (value instanceof Uint8Array || value instanceof Int8Array) {
          result[key] = '[' + value.constructor.name + ': ' + value.length + ' bytes]';
        } else if (typeof value === 'object' && value !== null) {
          // Проверяем, не является ли это бинарными данными
          const keys = Object.keys(value);
          if (keys.length > 0 && keys.every(k => /^\d+$/.test(k)) && 
              Object.values(value).every(v => typeof v === 'number' && v >= 0 && v <= 255)) {
            result[key] = '[Binary Data: ' + keys.length + ' bytes]';
          } else {
            result[key] = sanitizeObject(value, depth + 1);
          }
        } else {
          result[key] = value;
        }
      }
    }
    return result;
  }

  console.log("[Connect RPC DevTools] Перехватчик активирован");
})();