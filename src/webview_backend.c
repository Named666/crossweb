#define WIN32_LEAN_AND_MEAN
#define WEBVIEW_IMPLEMENTATION
#include "webview_backend.h"

// The native bridge is available to the top-level app document only. Check
// again after a modal operation in case the page changed during the prompt.
BOOL crossweb_is_app_page(struct webview *wv) {
    if (!wv || !wv->priv.webview2 || !wv->priv.webview2->webview) return FALSE;
    ICoreWebView2 *view = wv->priv.webview2->webview;
    WCHAR origin[128] = L"https://app.crossweb.invalid";
    if (wv->debug && !MultiByteToWideChar(CP_UTF8, 0, wv->url, -1, origin, 128)) return FALSE;
    LPWSTR source = NULL;
    if (FAILED(view->lpVtbl->get_Source(view, &source)) || !source) return FALSE;
    size_t n = wcslen(origin);
    BOOL trusted = n && wcsncmp(source, origin, n) == 0 && source[n] == L'/';
    CoTaskMemFree(source);
    return trusted;
}

static HRESULT map_bundle_folder(ICoreWebView2 *view) {
    const IID iid = {0xa0d6df20, 0x3b92, 0x416d, {0xaa,0x0c,0x43,0x7a,0x9c,0x72,0x78,0x57}};
    WCHAR folder[MAX_PATH];
    DWORD length = GetModuleFileNameW(NULL, folder, MAX_PATH);
    if (!length || length >= MAX_PATH) return E_FAIL;
    WCHAR *end = wcsrchr(folder, L'\\');
    if (!end || end - folder + 5 > MAX_PATH) return E_FAIL;
    wcscpy(end + 1, L"web");
    ICoreWebView2_3 *v3 = NULL;
    HRESULT hr = view->lpVtbl->QueryInterface(view, &iid, (void **)&v3);
    if (FAILED(hr)) return hr;
    hr = v3->lpVtbl->SetVirtualHostNameToFolderMapping(v3, L"app.crossweb.invalid", folder,
        COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY);
    v3->lpVtbl->Release(v3);
    return hr;
}

HRESULT crossweb_open_bundle(struct webview *wv) {
    ICoreWebView2 *view = wv->priv.webview2->webview;
    HRESULT hr = map_bundle_folder(view);
    if (FAILED(hr)) return hr;
    return view->lpVtbl->Navigate(view, L"https://app.crossweb.invalid/index.html");
}
