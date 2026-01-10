// fetch-interceptor.js
// Резервный перехват gRPC-Web запросов на уровне fetch/XHR

(() => {
  if (window.__FETCH_INTERCEPTOR_HOOKED__) return;
  window.__FETCH_INTERCEPTOR_HOOKED__ = true;

  const POST_TYPE = "__GRPCWEB_DEVTOOLS__";

  // Функция для определения, является ли запрос gRPC-Web
  function isGrpcWebRequest(url, headers) {
    if (!url) return false;
    
    // Проверяем Content-Type
    const contentType = headers?.get?.('content-type') || headers?.['content-type'] || '';
    if (contentType.includes('application/grpc-web') || 
        contentType.includes('application/grpc-web+proto') ||
        contentType.includes('application/grpc-web+json')) {
      return true;
    }
    
    // Проверяем URL паттерны
    if (url.includes('/grpc.') || url.includes('/grpc-web')) {
      return true;
    }
    
    return false;
  }

  // Перехват fetch
  const originalFetch = window.fetch;
  window.fetch = function(...args) {
    const [url, options = {}] = args;
    const requestUrl = typeof url === 'string' ? url : url?.url || '';
    const headers = options.headers || url?.headers || new Headers();
    
    if (isGrpcWebRequest(requestUrl, headers)) {
      const method = requestUrl.split('/').pop() || 'unknown';
      const methodType = 'unary'; // По умолчанию, можно улучшить определение
      
        // Логируем запрос
      try {
        const body = options.body || url?.body;
        let requestData = undefined;
        
        if (body) {
          if (typeof body === 'string') {
            try {
              // Проверяем, не является ли это бинарными данными в текстовом виде
              const text = body;
              if (text.length > 0 && /^[\x00-\x1F\x7F-\xFF]/.test(text)) {
                // Вероятно бинарные данные
                requestData = '[Binary Data: ' + text.length + ' bytes]';
              } else {
                requestData = JSON.parse(body);
              }
            } catch (e) {
              // Если не JSON, это бинарные данные
              requestData = '[Binary Data: ' + (body.length || 0) + ' bytes]';
            }
          } else if (body instanceof ArrayBuffer) {
            requestData = '[ArrayBuffer: ' + body.byteLength + ' bytes]';
          } else if (body instanceof Uint8Array || body instanceof Int8Array) {
            requestData = '[' + body.constructor.name + ': ' + body.length + ' bytes]';
          } else if (body instanceof Blob) {
            requestData = '[Blob: ' + body.size + ' bytes]';
          } else {
            requestData = body;
          }
        }
        
        window.postMessage({
          type: POST_TYPE,
          method: method,
          methodType: methodType,
          request: requestData,
        }, "*");
      } catch (e) {
        console.debug('[fetch-interceptor] Error logging request', e);
      }
      
      // Перехватываем ответ
      return originalFetch.apply(this, args)
        .then(response => {
          if (response.ok) {
            // Клонируем response для чтения без нарушения оригинального потока
            const clonedResponse = response.clone();
            
            // Пытаемся прочитать ответ
            clonedResponse.text()
              .then(text => {
                try {
                  let responseData;
                  try {
                    // Проверяем, не является ли это бинарными данными
                    if (text.length > 0 && /^[\x00-\x1F\x7F-\xFF]/.test(text)) {
                      // Вероятно бинарные данные (protobuf)
                      responseData = '[Binary Data: ' + text.length + ' bytes]';
                    } else {
                      responseData = JSON.parse(text);
                    }
                  } catch (e) {
                    // Если не JSON, это бинарные данные
                    responseData = text.length > 0 ? '[Binary Data: ' + text.length + ' bytes]' : undefined;
                  }
                  
                  window.postMessage({
                    type: POST_TYPE,
                    method: method,
                    methodType: methodType,
                    response: responseData,
                  }, "*");
                } catch (e) {
                  console.debug('[fetch-interceptor] Error parsing response', e);
                }
              })
              .catch(e => {
                // Игнорируем ошибки чтения ответа
                console.debug('[fetch-interceptor] Error reading response', e);
              });
          } else {
            // Логируем ошибку
            window.postMessage({
              type: POST_TYPE,
              method: method,
              methodType: methodType,
              error: {
                code: response.status,
                message: response.statusText,
              },
            }, "*");
          }
          
          return response;
        })
        .catch(error => {
          // Логируем ошибку сети
          window.postMessage({
            type: POST_TYPE,
            method: method,
            methodType: methodType,
            error: {
              code: error.code || -1,
              message: error.message || 'Network error',
            },
          }, "*");
          
          throw error;
        });
    }
    
    // Для не-gRPC запросов просто вызываем оригинальный fetch
    return originalFetch.apply(this, args);
  };

  // Перехват XMLHttpRequest (для старых библиотек)
  const originalXHROpen = XMLHttpRequest.prototype.open;
  const originalXHRSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function(method, url, ...args) {
    this._grpcDevToolsUrl = url;
    this._grpcDevToolsMethod = method;
    return originalXHROpen.apply(this, [method, url, ...args]);
  };

  XMLHttpRequest.prototype.send = function(...args) {
    const url = this._grpcDevToolsUrl;
    const body = args[0];
    
    if (isGrpcWebRequest(url, this)) {
      const methodName = url?.split('/').pop() || 'unknown';
      
      // Логируем запрос
      try {
        let requestData = undefined;
        if (body) {
          if (typeof body === 'string') {
            try {
              // Проверяем, не является ли это бинарными данными
              if (body.length > 0 && /^[\x00-\x1F\x7F-\xFF]/.test(body)) {
                requestData = '[Binary Data: ' + body.length + ' bytes]';
              } else {
                requestData = JSON.parse(body);
              }
            } catch (e) {
              requestData = '[Binary Data: ' + (body.length || 0) + ' bytes]';
            }
          } else if (body instanceof ArrayBuffer) {
            requestData = '[ArrayBuffer: ' + body.byteLength + ' bytes]';
          } else if (body instanceof Uint8Array || body instanceof Int8Array) {
            requestData = '[' + body.constructor.name + ': ' + body.length + ' bytes]';
          } else if (body instanceof Blob) {
            requestData = '[Blob: ' + body.size + ' bytes]';
          } else {
            requestData = body;
          }
        }
        
        window.postMessage({
          type: POST_TYPE,
          method: methodName,
          methodType: 'unary',
          request: requestData,
        }, "*");
      } catch (e) {
        console.debug('[fetch-interceptor] Error logging XHR request', e);
      }
      
      // Перехватываем ответ
      const originalOnReadyStateChange = this.onreadystatechange;
      this.onreadystatechange = function() {
        if (this.readyState === 4) {
          try {
            if (this.status >= 200 && this.status < 300) {
              let responseData;
              try {
                const text = this.responseText;
                if (text) {
                  try {
                    // Проверяем, не является ли это бинарными данными
                    if (text.length > 0 && /^[\x00-\x1F\x7F-\xFF]/.test(text)) {
                      responseData = '[Binary Data: ' + text.length + ' bytes]';
                    } else {
                      responseData = JSON.parse(text);
                    }
                  } catch (e) {
                    responseData = text.length > 0 ? '[Binary Data: ' + text.length + ' bytes]' : undefined;
                  }
                }
                
                window.postMessage({
                  type: POST_TYPE,
                  method: methodName,
                  methodType: 'unary',
                  response: responseData,
                }, "*");
              } catch (e) {
                console.debug('[fetch-interceptor] Error parsing XHR response', e);
              }
            } else {
              window.postMessage({
                type: POST_TYPE,
                method: methodName,
                methodType: 'unary',
                error: {
                  code: this.status,
                  message: this.statusText,
                },
              }, "*");
            }
          } catch (e) {
            console.debug('[fetch-interceptor] Error logging XHR response', e);
          }
        }
        
        if (originalOnReadyStateChange) {
          return originalOnReadyStateChange.apply(this, arguments);
        }
      };
    }
    
    return originalXHRSend.apply(this, args);
  };

  console.log("[Fetch/XHR Interceptor] Резервный перехватчик активирован");
})();

