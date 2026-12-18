
#include "ipc.h"

#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef __ANDROID__
extern void android_response(const char *id, const char *response_json);
#endif

static IpcEvalFn ipc_eval_fn = NULL;
static void *ipc_eval_userdata = NULL;
static IpcInstallBridgeFn ipc_install_fn = NULL;
static void *ipc_install_userdata = NULL;
static int ipc_bridge_installed = 0;
static int ipc_bridge_regs = 0;

static const char *ipc_bridge_js =
    "(function(){"
    "if(window.external&&window.external.__bridgeInstalled)return;"
    "var post=window.__crosswebPost;"
    "var hasHost=typeof post==='function'||(window.chrome&&window.chrome.webview&&window.chrome.webview.postMessage)||(window.crossweb&&window.crossweb.postMessage);"
    "if(!hasHost)return;"
    "try{delete window.__crosswebPost;}catch(e){}"
    "var NativeError=Error;"
    "window.external=window.external||{};"
    "window.external.__bridgeInstalled=true;"
    "window.external.__bridgeEpoch=1;"
    "var SEP=String.fromCharCode(30);"
    "function encodePayload(value){"
    "if(value===undefined||value===null)return '';"
    "var text=(typeof value==='string')?value:JSON.stringify(value);"
    "var bytes=new TextEncoder().encode(text);"
    "var bin='';"
    "for(var i=0;i<bytes.length;i++)bin+=String.fromCharCode(bytes[i]);"
    "return btoa(bin);"
    "}"
    "function hookCrossweb(){"
    "if(window.crossweb&&!window.crossweb.__hooked){"
    "window.crossweb.__hooked=true;"
    "window.crossweb.onmessage=function(event){"
    "var raw=(typeof event.data==='string')?event.data:'';"
    "var result;try{result=JSON.parse(raw);}catch(e){result={ok:false,error:'bad reply'};}"
    "if(window.external.__waitId&&window.external.onMessage){"
    "var id=window.external.__waitId;window.external.__waitId='';"
    "window.external.onMessage(id,result);}"
    "};}}"
    "function deliver(message){"
    "if(typeof post==='function')return post(message);"
    "hookCrossweb();"
    "if(window.chrome&&window.chrome.webview&&window.chrome.webview.postMessage){"
    "window.chrome.webview.postMessage(message);return 'ok';}"
    "if(window.crossweb&&window.crossweb.postMessage){"
    "window.crossweb.postMessage(message);return 'ok';}"
    "return '';"
    "}"
    "function stackUrl(line){"
    "var at=line.lastIndexOf('@');"
    "if(at<0)return '';"
    "var rest=line.slice(at+1);"
    "var a=rest.lastIndexOf(':');"
    "var b=a>0?rest.lastIndexOf(':',a-1):-1;"
    "if(b>0){"
    "var lineNo=rest.slice(b+1,a),col=rest.slice(a+1),k,digits=true;"
    "if(lineNo&&col){"
    "for(k=0;k<lineNo.length;k++) if(lineNo.charCodeAt(k)<48||lineNo.charCodeAt(k)>57) digits=false;"
    "for(k=0;k<col.length;k++) if(col.charCodeAt(k)<48||col.charCodeAt(k)>57) digits=false;"
    "if(digits)return rest.slice(0,b);"
    "}}"
    "return rest;"
    "}"
    "function ownScript(url){"
    "var scripts,i;"
    "if(!url)return true;"
    "if(url===String(location.href))return true;"
    "if(url.indexOf('://')<0)return true;"
    "scripts=document.getElementsByTagName('script');"
    "for(i=0;i<scripts.length;i++) if(scripts[i].src&&String(scripts[i].src)===url)return true;"
    "return false;"
    "}"
    "function callerAllowed(){"
    "var text,lines,i,url;"
    "try{text=String(new NativeError().stack||'');}catch(e){window.external.__bridgeDebug='stack';return false;}"
    "lines=text.split('\\n');"
    "for(i=0;i<lines.length;i++){"
    "url=stackUrl(lines[i]);"
    "if(!ownScript(url)){window.external.__bridgeDebug=text;return false;}"
    "}"
    "return true;"
    "}"
    "hookCrossweb();"
    "window.external.invoke=function(cmd,payload){"
    "if(!callerAllowed())return '';"
    "var id=Math.random().toString(36).slice(2)+Date.now().toString(36);"
    "var normalized=(payload===undefined||payload===null)?'':(typeof payload==='string'?payload:JSON.stringify(payload));"
    "var message=id+SEP+String(cmd||'')+SEP+encodePayload(normalized);"
    "window.external.__waitId=id;"
    "var status;try{status=deliver(message);}catch(e){window.external.__bridgeDebug='deliver:'+e;window.external.__waitId='';return '';}"
    "if(status!=='ok'){window.external.__bridgeDebug='status:'+status+':'+typeof post;window.external.__waitId='';return '';}"
    "return id;"
    "};"
    "})();";

#define IPC_QUEUE_CAP 64
#define IPC_SEPARATOR '\x1e'

static IpcMessage queue[IPC_QUEUE_CAP];
static int queue_head = 0;
static int queue_tail = 0;
static int queue_count = 0;
static webview_t active_webview = NULL;

static void ipc_queue_clear(void) {
    queue_head = 0;
    queue_tail = 0;
    queue_count = 0;
}

static bool ipc_queue_push(const IpcMessage *msg) {
    if (queue_count >= IPC_QUEUE_CAP) {
        return false;
    }
    queue[queue_tail] = *msg;
    queue_tail = (queue_tail + 1) % IPC_QUEUE_CAP;
    queue_count++;
    return true;
}

bool ipc_identifier_ok(const char *value, size_t max_len) {
    if (value == NULL || value[0] == '\0' || max_len < 2) return false;
    size_t n = 0;
    for (const unsigned char *p = (const unsigned char *)value; *p; ++p) {
        unsigned char c = *p;
        int ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                 (c >= '0' && c <= '9') || c == '.' || c == '_' || c == ':' || c == '-';
        if (!ok) return false;
        n++;
        if (n >= max_len) return false;
    }
    return true;
}

static bool base64_encode(const unsigned char *input, size_t len, char *output, size_t output_cap) {
    static const char table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t needed = ((len + 2) / 3) * 4;
    if (output_cap < needed + 1) {
        return false;
    }
    size_t j = 0;
    for (size_t i = 0; i < len; i += 3) {
        unsigned int octet_a = input[i];
        unsigned int octet_b = (i + 1) < len ? input[i + 1] : 0;
        unsigned int octet_c = (i + 2) < len ? input[i + 2] : 0;

        unsigned int triple = (octet_a << 16) | (octet_b << 8) | octet_c;

        output[j++] = table[(triple >> 18) & 0x3F];
        output[j++] = table[(triple >> 12) & 0x3F];
        output[j++] = (i + 1) < len ? table[(triple >> 6) & 0x3F] : '=';
        output[j++] = (i + 2) < len ? table[triple & 0x3F] : '=';
    }
    output[j] = '\0';
    return true;
}

static int base64_value(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    if (c == '=') return -2; // padding
    return -1;
}

static bool base64_decode(const char *input, unsigned char *output, size_t output_cap, size_t *written) {
    int val = 0;
    int valb = -8;
    size_t out_len = 0;
    for (const char *p = input; *p; ++p) {
        int v = base64_value(*p);
        if (v == -1) {
            return false;
        }
        if (v == -2) {
            break;
        }
        val = (val << 6) | v;
        valb += 6;
        if (valb >= 0) {
            if (out_len >= output_cap) {
                return false;
            }
            output[out_len++] = (unsigned char)((val >> valb) & 0xFF);
            valb -= 8;
        }
    }
    if (written) {
        *written = out_len;
    }
    if (out_len < output_cap) {
        output[out_len] = '\0';
    }
    return true;
}

void ipc_set_eval(IpcEvalFn fn, void *userdata) {
    ipc_eval_fn = fn;
    ipc_eval_userdata = userdata;
}

const char *ipc_bridge_script(void) {
    return ipc_bridge_js;
}

void ipc_set_bridge_installer(IpcInstallBridgeFn fn, void *userdata) {
    ipc_install_fn = fn;
    ipc_install_userdata = userdata;
}

void ipc_reset_bridge(void) {
    ipc_bridge_installed = 0;
}

int ipc_bridge_registration_count(void) {
    return ipc_bridge_regs;
}

void ipc_inject_bridge(void) {
    if (ipc_bridge_installed) return;
    if (ipc_install_fn == NULL) return;
    if (!ipc_install_fn(ipc_bridge_js, ipc_install_userdata)) return;
    ipc_bridge_installed = 1;
    ipc_bridge_regs++;
}

void ipc_init(webview_t wv) {
    active_webview = wv;
    ipc_queue_clear();
}

bool ipc_receive(IpcMessage *msg) {
    if (queue_count == 0 || msg == NULL) {
        return false;
    }
    *msg = queue[queue_head];
    queue_head = (queue_head + 1) % IPC_QUEUE_CAP;
    queue_count--;
    return true;
}

static bool decode_payload_field(const char *encoded, char *out, size_t out_cap) {
    if (encoded == NULL) {
        if (out_cap > 0) out[0] = '\0';
        return true;
    }
    size_t max_bytes = out_cap ? out_cap - 1 : 0;
    unsigned char *buffer = (unsigned char *)out;
    size_t written = 0;
    if (!base64_decode(encoded, buffer, max_bytes, &written)) {
        return false;
    }
    if (written < out_cap) {
        out[written] = '\0';
    }
    return true;
}

bool ipc_handle_js_message(const char *message) {
    if (message == NULL) {
        return false;
    }
    const char *first = strchr(message, IPC_SEPARATOR);
    if (!first) {
        return false;
    }
    const char *second = strchr(first + 1, IPC_SEPARATOR);
    if (!second) {
        return false;
    }

    size_t id_len = (size_t)(first - message);
    size_t cmd_len = (size_t)(second - (first + 1));
    if (id_len == 0 || id_len >= IPC_MAX_ID_LEN) {
        return false;
    }
    if (cmd_len == 0 || cmd_len >= IPC_MAX_CMD_LEN) {
        return false;
    }

    IpcMessage msg = {0};
    memcpy(msg.id, message, id_len);
    msg.id[id_len] = '\0';
    memcpy(msg.cmd, first + 1, cmd_len);
    msg.cmd[cmd_len] = '\0';

    if (!ipc_identifier_ok(msg.id, IPC_MAX_ID_LEN) || !ipc_identifier_ok(msg.cmd, IPC_MAX_CMD_LEN)) {
        return false;
    }

    if (!decode_payload_field(second + 1, msg.payload, sizeof(msg.payload))) {
        fprintf(stderr, "IPC: failed to decode payload for %s\n", msg.cmd);
        ipc_response(msg.id, "{\"ok\":false,\"error\":\"invalid payload\"}");
        return false;
    }

    if (!ipc_queue_push(&msg)) {
        fprintf(stderr, "IPC: queue full, dropping %s\n", msg.id);
        ipc_response(msg.id, "{\"ok\":false,\"error\":\"ipc queue full\"}");
        return false;
    }
    return true;
}

static char *build_dispatch_script(const char *format, const char *id, const char *encoded_payload) {
    if (id == NULL || encoded_payload == NULL) {
        return NULL;
    }
    int needed = snprintf(NULL, 0, format, id, encoded_payload);
    if (needed <= 0) {
        return NULL;
    }
    char *buffer = (char *)malloc((size_t)needed + 1);
    if (buffer == NULL) {
        return NULL;
    }
    snprintf(buffer, (size_t)needed + 1, format, id, encoded_payload);
    return buffer;
}

static void ipc_eval_encoded(const char *token, const char *json, const char *tmpl) {
    if (ipc_eval_fn == NULL || json == NULL) {
        return;
    }
    size_t len = strlen(json);
    size_t encoded_cap = ((len + 2) / 3) * 4 + 4;
    char *encoded = (char *)malloc(encoded_cap);
    if (encoded == NULL) {
        return;
    }
    if (!base64_encode((const unsigned char *)json, len, encoded, encoded_cap)) {
        free(encoded);
        return;
    }
    char *script = build_dispatch_script(tmpl, token, encoded);
    free(encoded);
    if (script != NULL) {
        ipc_eval_fn(script, ipc_eval_userdata);
        free(script);
    }
}

void ipc_response(const char *id, const char *response_json) {
    if (!ipc_identifier_ok(id, IPC_MAX_ID_LEN) || response_json == NULL) {
        return;
    }
#ifdef __ANDROID__
    android_response(id, response_json);
#else
    ipc_eval_encoded(id, response_json,
        "if(window.external&&window.external.onMessage){window.external.onMessage(\"%s\",JSON.parse(atob(\"%s\")));}");
#endif
}

void ipc_emit_event(const char *event, const char *data_json) {
    if (!ipc_identifier_ok(event, IPC_MAX_CMD_LEN) || data_json == NULL) {
        return;
    }
    ipc_eval_encoded(event, data_json,
        "if(window.external&&window.external.onEvent){window.external.onEvent(\"%s\",JSON.parse(atob(\"%s\")));}");
}

void ipc_deinit(void) {
    ipc_queue_clear();
    active_webview = NULL;
}