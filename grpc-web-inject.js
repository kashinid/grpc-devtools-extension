// grpc-web-inject.js

(() => {
  if (window.__GRPCWEB_DEVTOOLS_HOOKED__) return;
  window.__GRPCWEB_DEVTOOLS_HOOKED__ = true;

  const postType = "__GRPCWEB_DEVTOOLS__";

  // Функция для безопасной сериализации данных
  function safeSerialize(data) {
    if (data === undefined || data === null) return data;
    
    // Обработка бинарных данных
    if (data instanceof ArrayBuffer) {
      return '[ArrayBuffer: ' + data.byteLength + ' bytes]';
    }
    
    if (data instanceof Uint8Array || 
        data instanceof Int8Array ||
        data instanceof Uint16Array ||
        data instanceof Int16Array ||
        data instanceof Uint32Array ||
        data instanceof Int32Array ||
        data instanceof Float32Array ||
        data instanceof Float64Array) {
      return '[' + data.constructor.name + ': ' + data.length + ' bytes]';
    }
    
    // Проверяем, является ли объект массивом байтов (объект с числовыми ключами)
    if (typeof data === 'object' && !Array.isArray(data) && data !== null) {
      const keys = Object.keys(data);
      // Если все ключи - числа и значения - числа в диапазоне 0-255, это вероятно бинарные данные
      if (keys.length > 0 && keys.every(k => /^\d+$/.test(k)) && 
          Object.values(data).every(v => typeof v === 'number' && v >= 0 && v <= 255)) {
        return '[Binary Data: ' + keys.length + ' bytes]';
      }
    }
    
    // Стандартная обработка
    if (typeof data.toObject === 'function') {
      const obj = data.toObject();
      // Рекурсивно обрабатываем вложенные объекты
      return sanitizeObject(obj);
    }
    
    if (typeof data === 'object' && data !== null) {
      return sanitizeObject(data);
    }
    
    return data;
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

  const StreamInterceptor = function (method, request, stream) {
    this._callbacks = {};
    const methodType = "server_streaming";

    window.postMessage({
      type: postType,
      method,
      methodType,
      request: safeSerialize(request),
    }, "*");

    stream.on('data', response => {
      window.postMessage({
        type: postType,
        method,
        methodType,
        response: safeSerialize(response),
      }, "*");
      if (this._callbacks['data']) this._callbacks['data'](response);
    });

    stream.on('status', status => {
      if (status.code === 0) {
        window.postMessage({
          type: postType,
          method,
          methodType,
          response: "EOF",
        }, "*");
      }
      if (this._callbacks['status']) this._callbacks['status'](status);
    });

    stream.on('error', error => {
      if (error.code !== 0) {
        window.postMessage({
          type: postType,
          method,
          methodType,
          error: {
            code: error.code,
            message: error.message,
          },
        }, "*");
      }
      if (this._callbacks['error']) this._callbacks['error'](error);
    });

    this._stream = stream;
  };

  StreamInterceptor.prototype.on = function (type, callback) {
    this._callbacks[type] = callback;
    return this;
  };

  StreamInterceptor.prototype.cancel = function () {
    this._stream.cancel();
  };

  // Функция для перехвата клиента
  function hookClient(client) {
    if (!client || !client.client_) return false;
    
    let hooked = false;

    if (client.client_.rpcCall && !client.client_.rpcCall_) {
      client.client_.rpcCall_ = client.client_.rpcCall;
      client.client_.rpcCall = function (method, request, metadata, methodInfo, callback) {
        let posted = false;
        const newCallback = (err, response) => {
          if (!posted) {
              window.postMessage({
                type: postType,
                method,
                methodType: "unary",
                request: safeSerialize(request),
                response: err ? undefined : safeSerialize(response),
                error: err ? { code: err.code, message: err.message } : undefined,
              }, "*");
            posted = true;
          }
          callback(err, response);
        };
        return this.rpcCall_(method, request, metadata, methodInfo, newCallback);
      };

      client.client_.unaryCall = function (method, request, metadata, methodInfo) {
        return new Promise((resolve, reject) => {
          this.rpcCall(method, request, metadata, methodInfo, (err, response) => {
            err ? reject(err) : resolve(response);
          });
        });
      };
      hooked = true;
    }

    if (client.client_.serverStreaming && !client.client_.serverStreaming_) {
      client.client_.serverStreaming_ = client.client_.serverStreaming;
      client.client_.serverStreaming = function (method, request, metadata, methodInfo) {
        const stream = client.client_.serverStreaming_(method, request, metadata, methodInfo);
        return new StreamInterceptor(method, request, stream);
      };
      hooked = true;
    }
    
    return hooked;
  }

  window.__GRPCWEB_DEVTOOLS__ = function (clients) {
    if (!Array.isArray(clients)) return;

    clients.forEach(client => {
      hookClient(client);
    });
  };

  // Автоматическое обнаружение клиентов через периодическую проверку
  // Это помогает перехватить клиенты, созданные после загрузки страницы
  const autoHookInterval = setInterval(() => {
    try {
      // Ищем клиенты в различных местах, где они могут быть сохранены
      const possibleClients = [];
      
      // Проверяем window на наличие клиентов
      for (const key in window) {
        try {
          const obj = window[key];
          if (obj && typeof obj === 'object' && obj.client_ && 
              (obj.client_.rpcCall || obj.client_.serverStreaming)) {
            if (!obj.client_.rpcCall_ && !obj.client_.serverStreaming_) {
              possibleClients.push(obj);
            }
          }
        } catch (e) {
          // Игнорируем ошибки доступа к свойствам
        }
      }
      
      // Перехватываем найденные клиенты
      possibleClients.forEach(client => {
        if (hookClient(client)) {
          console.debug('[grpc-web-inject] Auto-hooked client');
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
})();